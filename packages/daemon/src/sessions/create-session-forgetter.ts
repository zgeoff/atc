import type { SessionID, WorkspaceCleanup } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection, toSettledResult } from '@zgeoff/std';
import { collectSessionSubtree } from '../auth/collect-session-subtree';
import type { ForgetRefusals, ForgetResult, KillOutcome } from '../types';
import type { ConfirmTokens } from './create-confirm-tokens';
import type { ForgetCleanup } from './create-forget-cleanup';
import type { SessionHold } from './create-host-dir-claims';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import type { Session } from './session';

interface SessionForgetterDeps {
  readonly manager: Pick<
    SessionManager,
    | 'sessions'
    | 'collectChildren'
    | 'requireExecution'
    | 'pickKillCapability'
    | 'kill'
    | 'findProvider'
    | 'forget'
    | 'probeHarnessEnded'
    | 'stopMessageBridge'
    | 'holdSessions'
  >;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;
  readonly tokens: Pick<ConfirmTokens, 'mintToken' | 'claimToken'>;
  readonly cleanup: ForgetCleanup;
}

export interface SessionForgetter {
  readonly killSession: (id: SessionID, stopOnly: boolean) => Promise<KillOutcome>;

  readonly forgetSession: (
    id: SessionID,
    confirmToken: string | undefined,
    refuse: ForgetRefusals,
    caller: SessionID | null,
  ) => Promise<ForgetResult | 'missing'>;
}

interface ForgottenFolders {
  readonly session: Session;

  readonly forgettable: readonly Session[];
  readonly headlessRunning: ReadonlySet<Session>;
  readonly destroyed: boolean;

  readonly hold: SessionHold;
}

export function createSessionForgetter(deps: SessionForgetterDeps): SessionForgetter {
  const manager = deps.manager;
  const findRuntime = deps.findRuntime;
  const tokens = deps.tokens;
  const cleanup = deps.cleanup;

  const stopEndedHeadlessRuns = (set: readonly Session[]): void => {
    for (const session of set) {
      if (session.state === 'exited') {
        ignoreRejection(
          findRuntime(session.id)?.stopHeadlessRun('end'),
          'the run records how it ended, and its stop only resolves',
        );
      }
    }
  };

  const collectForgettable = (session: Session): Session[] => [
    ...new Set([
      session,
      ...manager.collectChildren(session.id),
      ...manager.sessions.filter(
        (other) => other.hostKey === session.hostKey && other.target === session.target,
      ),
    ]),
  ];

  // A stop does not wait for a headless turn's process to exit, so a session that ever started one
  // counts as possibly still running in its folders.
  const collectHeadlessRunning = (forgettable: readonly Session[]): Set<Session> =>
    new Set(forgettable.filter((other) => findRuntime(other.id)?.headlessStarted === true));

  const removeForgottenFolders = async (removal: ForgottenFolders): Promise<WorkspaceCleanup> => {
    const session = removal.session;
    const forgettable = removal.forgettable;
    const hold = removal.hold;

    // A message bridge runs beside the daemon and writes in the session's state folder, so its
    // stop must finish even when the session's host is gone.
    const probeHarnessEnded = async (other: Session, hostDestroyed: boolean): Promise<boolean> => {
      const bridgeStop = await toSettledResult(manager.stopMessageBridge(other.id));
      const harnessEnded = await manager.probeHarnessEnded(other.id);

      return isSessionEnded({
        bridgeStopped: bridgeStop.status === 'fulfilled',
        hostDestroyed,
        harnessEnded,
        headless: removal.headlessRunning.has(other),
      });
    };

    const removeFolders = async (other: Session): Promise<WorkspaceCleanup> => {
      const hostDestroyed =
        removal.destroyed && other.hostKey === session.hostKey && other.target === session.target;

      const harnessEnded = await probeHarnessEnded(other, hostDestroyed);

      return cleanup.removeSessionFolders(other, { hostDestroyed, harnessEnded, hold });
    };

    const removed = forgettable.filter((other) => !manager.sessions.includes(other));

    hold.release(forgettable.filter((other) => manager.sessions.includes(other)));

    for (const other of removed) {
      if (other !== session) {
        await removeFolders(other);
      }
    }

    return removeFolders(session);
  };

  const withHeldSessions = async <T>(
    forgettable: readonly Session[],
    run: (hold: SessionHold) => Promise<T>,
  ): Promise<T> => {
    const hold = manager.holdSessions(forgettable);

    try {
      return await run(hold);
    } catch (error) {
      hold.release(forgettable.filter((other) => manager.sessions.includes(other)));
      throw error;
    }
  };

  return {
    killSession: async (id, stopOnly) => {
      const session = manager.sessions.find((x) => x.id === id);

      if (session === undefined) {
        return 'missing';
      }

      for (const live of [session, ...manager.collectChildren(id)]) {
        if (live.pty !== null) {
          manager.requireExecution(live, manager.pickKillCapability(live));
        }
      }

      const set = [session, ...manager.collectChildren(id)];
      const forgettable = collectForgettable(session);
      const headlessRunning = collectHeadlessRunning(forgettable);

      const killed = await withHeldSessions(forgettable, async (hold) => {
        const outcome = await manager.kill(id, stopOnly);

        stopEndedHeadlessRuns(set);

        if (outcome === 'removed') {
          await removeForgottenFolders({
            session,
            forgettable,
            headlessRunning,
            destroyed: false,
            hold,
          });
        } else {
          hold.release(forgettable);
        }

        return outcome;
      });

      return killed;
    },

    forgetSession: async (id, confirmToken, refuse, caller) => {
      const session = manager.sessions.find((x) => x.id === id);

      if (session === undefined) {
        return 'missing';
      }

      const owned = caller !== null && collectSessionSubtree(manager.sessions, caller).has(id);

      const inheritsPin =
        !owned && manager.sessions.some((x) => x.id === session.parent && x.pinned);

      if (refuse.pinned && (session.pinned || inheritsPin)) {
        throw new AtcError(
          'session_pinned',
          `session ${id} is pinned, or is a sub-session of a pinned session and the caller neither is its parent nor spawned it, directly or through other sessions; remove the pin before forgetting it`,
          { session: id },
        );
      }

      if (
        refuse.live &&
        (session.pty !== null || (session.mode === 'headless' && session.state !== 'exited'))
      ) {
        throw new AtcError('session_live', `session ${id} is live; stop it before forgetting it`, {
          session: id,
        });
      }

      // only the session that owns its host destroys it, so a sub-session sharing it needs no token
      if (
        session.hostKey === session.id &&
        manager.findProvider(session)?.capabilities.destroy === true
      ) {
        manager.requireExecution(session, 'destroy');

        if (confirmToken === undefined) {
          return tokens.mintToken(id);
        }

        tokens.claimToken(id, confirmToken);
      }

      const set = [session, ...manager.collectChildren(id)];
      const forgettable = collectForgettable(session);
      const headlessRunning = collectHeadlessRunning(forgettable);

      const forgotten = await withHeldSessions<ForgetResult>(forgettable, async (hold) => {
        const destroyed = await manager.forget(id);

        stopEndedHeadlessRuns(set);

        const workspace = await removeForgottenFolders({
          session,
          forgettable,
          headlessRunning,
          destroyed,
          hold,
        });

        return { forgotten: true, destroyed, workspace };
      });

      return forgotten;
    },
  };
}

interface SessionEndFacts {
  readonly bridgeStopped: boolean;

  readonly hostDestroyed: boolean;
  readonly harnessEnded: boolean;

  readonly headless: boolean;
}

function isSessionEnded(facts: SessionEndFacts): boolean {
  return facts.bridgeStopped && (facts.hostDestroyed || (facts.harnessEnded && !facts.headless));
}
