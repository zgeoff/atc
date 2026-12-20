import type { SessionID, SessionLifecycle } from '@atcx/contract';
import { isHeadlessSession } from './is-headless-session';
import type { Session } from './session';

interface ReadSessionView {
  readonly id: SessionID;
  readonly vm: SessionLifecycle['vm'];
}

export interface HostStateRead {
  readonly hostKey: SessionID;
  readonly target: string;

  // Each headless session on the host, with the host state it showed as the read began.
  readonly sessions: readonly ReadSessionView[];
}

interface HostStatePlan {
  readonly reads: HostStateRead[];

  // The headless sessions on a host that a terminal or a turn keeps awake.
  readonly awake: SessionID[];

  // Whether any host holds a headless session whose state the daemon follows.
  readonly isWatching: boolean;
}

type ReadSession = Pick<
  Session,
  'id' | 'mode' | 'keptHeadless' | 'pty' | 'turnRunning' | 'hostKey' | 'target' | 'vm'
>;

interface HostEntry {
  readonly hostKey: SessionID;
  readonly target: string;
  readonly sessions: ReadSessionView[];
  isBusy: boolean;
}

// A host with a terminal or a turn on it is awake, so only an idle host needs a read.
export function collectHostStateReads<T extends ReadSession>(
  sessions: readonly T[],
  canReadHost: (session: T) => boolean,
): HostStatePlan {
  const hosts = new Map<string, HostEntry>();

  for (const session of sessions) {
    const key = `${session.target}\u0000${session.hostKey}`;

    const host = hosts.get(key) ?? {
      hostKey: session.hostKey,
      target: session.target,
      sessions: [],
      isBusy: false,
    };

    host.isBusy ||= session.pty !== null || session.turnRunning;

    if (isHeadlessSession(session) && canReadHost(session)) {
      host.sessions.push({ id: session.id, vm: session.vm });
    }

    hosts.set(key, host);
  }

  const held = [...hosts.values()].filter((host) => host.sessions.length > 0);

  return {
    reads: held
      .filter((host) => !host.isBusy)
      .map((host) => ({ hostKey: host.hostKey, target: host.target, sessions: host.sessions })),
    awake: held
      .filter((host) => host.isBusy)
      .flatMap((host) => host.sessions)
      .filter((session) => session.vm !== 'awake')
      .map((session) => session.id),
    isWatching: held.length > 0,
  };
}
