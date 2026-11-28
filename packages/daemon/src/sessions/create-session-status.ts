import type { SessionID } from '@atcx/contract';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import { parseStatusMessage } from './parse-status-message';
import type { Session } from './session';

// The answer to a program's query. It always ends in ST, which every program accepts.
const QUERY_ANSWER = '\u001B]7501;?\u001B\\';

interface SessionStatusDeps {
  readonly manager: Pick<SessionManager, 'findSessionAdapter' | 'updateStatus' | 'sessions'>;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;
}

export interface SessionStatus {
  // Reads one chunk of the session's output. It answers each query before it returns, so the
  // caller must read a chunk before any client sees it.
  readonly readOutput: (session: Session, data: string) => void;

  // Takes the session's state from its root record again.
  readonly reapply: (sessionID: SessionID) => void;

  readonly dropUnfinished: (sessionID: SessionID) => void;
}

export function createSessionStatus(deps: SessionStatusDeps): SessionStatus {
  const manager = deps.manager;

  // Before the agent starts, a start-up dialog on the screen is the wait that counts: Claude Code
  // reports `idle` while its own dialogs are open.
  const isScreenInCharge = (session: Session, runtime: SessionRuntime): boolean =>
    manager.findSessionAdapter(session)?.screenDetector?.untilAgentStart === true &&
    runtime.startedAt === null &&
    runtime.needsYouFromScreen;

  const applyRoot = (session: Session, runtime: SessionRuntime): void => {
    const root = runtime.statusRecords.findRoot();

    if (root !== null && !isScreenInCharge(session, runtime)) {
      manager.updateStatus(session.id, root);
    }
  };

  return {
    readOutput: (session, data) => {
      const runtime = deps.findRuntime(session.id);

      if (runtime === undefined) {
        return;
      }

      let isRootAffected = false;

      for (const scan of runtime.statusScanner.write(data)) {
        if (scan.kind === 'reset') {
          runtime.statusRecords.reset();
          continue;
        }

        const message = parseStatusMessage(scan.body);

        if (message === null) {
          continue;
        }

        if (message.kind === 'query') {
          session.pty?.write(QUERY_ANSWER);
          continue;
        }

        session.isStatusReporting = true;

        if (message.kind === 'clear') {
          runtime.statusRecords.clear(message.id);
        } else {
          runtime.statusRecords.set(message.record);

          isRootAffected ||= message.record.id === '';
        }
      }

      if (isRootAffected) {
        applyRoot(session, runtime);
      }
    },

    reapply: (sessionID) => {
      const session = manager.sessions.find((x) => x.id === sessionID);
      const runtime = deps.findRuntime(sessionID);

      if (session?.isStatusReporting === true && runtime !== undefined) {
        applyRoot(session, runtime);
      }
    },

    dropUnfinished: (sessionID) => {
      deps.findRuntime(sessionID)?.statusRecords.dropUnfinished();
    },
  };
}
