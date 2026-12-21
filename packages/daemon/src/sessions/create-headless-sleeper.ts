import type { SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import type { SessionRegistry } from './create-session-registry';
import { isHeadlessSession } from './is-headless-session';
import type { Session } from './session';
import type { SessionCallbacks } from './session-callbacks';

interface HeadlessSleeperDeps {
  readonly registry: Pick<
    SessionRegistry,
    'sessions' | 'findProvider' | 'hasHostLifecycle' | 'findExecutionRefusal'
  >;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange'>;
  readonly callbacks: Pick<SessionCallbacks, 'onEvent' | 'log'>;

  // True while no terminal, readying or headless turn, running or queued, is on the host.
  readonly isHostIdle: (hostKey: SessionID, target: string) => boolean;

  // True when the session lost its process without seeing it exit, so it may still run.
  readonly hasUnconfirmedEnd: (id: SessionID) => boolean;
}

// A turn's end sleeps the host only when every process on it was seen to exit. A stop of the
// session that owns the host sleeps it whatever ran there, since the stop asked for every process
// on it to end.
export type SleepCause = 'turn-end' | 'stop';

export interface HeadlessSleeper {
  // Puts the host of a headless session to sleep when nothing runs or waits on it. A host that
  // cannot sleep and a refused sleep each leave the session as it is.
  readonly trySleep: (session: Session, cause: SleepCause) => Promise<void>;
}

export function createHeadlessSleeper(deps: HeadlessSleeperDeps): HeadlessSleeper {
  const registry = deps.registry;

  const sleeping = new Set<string>();

  // Hosts where a turn's process was lost; a later turn's end does not show that it exited, so
  // only a stop puts such a host to sleep.
  const mayStillRun = new Set<string>();

  const hasUnconfirmedEndOnHost = (hostKey: SessionID, target: string): boolean =>
    registry.sessions.some(
      (other) =>
        other.hostKey === hostKey && other.target === target && deps.hasUnconfirmedEnd(other.id),
    );

  const markAsleep = (session: Session, hostKey: SessionID, target: string): void => {
    const provider = registry.findProvider(session);

    for (const onHost of registry.sessions) {
      if (
        onHost.hostKey === hostKey &&
        onHost.target === target &&
        registry.findProvider(onHost) === provider &&
        onHost.vm !== 'asleep'
      ) {
        onHost.vm = 'asleep';

        deps.callbacks.onEvent('state', onHost);
      }
    }

    deps.fleet.emitChange();
  };

  return {
    trySleep: async (session, cause) => {
      const provider = registry.findProvider(session);
      const hostKey = session.hostKey;
      const target = session.target;
      const key = `${target}/${hostKey}`;

      if (cause === 'turn-end' && hasUnconfirmedEndOnHost(hostKey, target)) {
        mayStillRun.add(key);
      }

      if (
        provider === null ||
        registry.findExecutionRefusal(session, 'suspend') !== null ||
        !registry.hasHostLifecycle(target) ||
        !isHeadlessSession(session) ||
        !registry.sessions.includes(session) ||
        sleeping.has(key) ||
        (cause === 'turn-end' && mayStillRun.has(key)) ||
        !deps.isHostIdle(hostKey, target)
      ) {
        return;
      }

      sleeping.add(key);

      try {
        await provider.suspendHost(hostKey, () => deps.isHostIdle(hostKey, target));
      } catch (error) {
        deps.callbacks.log(
          `atc could not put the host of session ${hostKey} to sleep after its headless ${cause === 'stop' ? 'stop' : 'turn'} (${error instanceof Error ? error.message : String(error)})`,
        );

        return;
      } finally {
        sleeping.delete(key);
      }

      mayStillRun.delete(key);

      // A turn that began while the sleep ran readies the host again, and reports it awake.
      if (deps.isHostIdle(hostKey, target)) {
        markAsleep(session, hostKey, target);
      }
    },
  };
}
