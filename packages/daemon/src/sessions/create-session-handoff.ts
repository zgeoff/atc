import type { SessionID, TurnEnd } from '@atcx/contract';
import type { TargetAccess } from '../auth/build-target-access-from-grants';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import { hasResumableTranscript } from './has-resumable-transcript';
import { requireSessionPluginDirs } from './require-session-plugin-dirs';
import { runEjectHandoff } from './run-eject-handoff';

interface HandoffTurn {
  readonly number: number;
  readonly write: () => void;
}

interface SessionHandoffDeps {
  readonly manager: Pick<
    SessionManager,
    | 'sessions'
    | 'findAdapter'
    | 'findSessionAdapter'
    | 'findProvider'
    | 'requireExecution'
    | 'requireAgentTarget'
    | 'yankHeadless'
    | 'adoptTerminal'
    | 'updateSurfaceState'
  >;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;

  readonly ejectExitWaitMs: number;

  // The handoff turn takes its queue place at the eject, so no turn submitted later starts while
  // the terminal's process still runs.
  readonly reserveTurn: (sessionID: SessionID, prompt: string) => HandoffTurn;
  readonly endQueuedTurn: (sessionID: SessionID, number: number, end: TurnEnd) => void;

  // Ends the terminal's running turn, since the ejected terminal reports no exit of its own.
  readonly endOpenTurns: (sessionID: SessionID, end: TurnEnd) => void;

  readonly scheduleResize: (sessionID: SessionID) => void;
}

export interface SessionHandoff {
  readonly yankSession: (
    id: SessionID,
    prompt: string,
  ) => 'ok' | 'missing' | 'unsupported' | 'no_transcript';

  readonly adoptSession: (
    id: SessionID,
    cols: number,
    rows: number,
    access: TargetAccess | null,
  ) => Promise<'ok' | 'missing' | 'no_transcript'>;
}

const EJECTED_END: TurnEnd = {
  kind: 'failed',
  reason: 'stopped',
  detail: 'the turn was stopped',
  usage: null,
};

const UNRESUMED_END: TurnEnd = {
  kind: 'failed',
  reason: 'process_lost',
  detail: 'the terminal process did not exit, so the session was not resumed',
  usage: null,
};

const UNRESUMED_MESSAGE = `eject failed: ${UNRESUMED_END.detail}`;

export function createSessionHandoff(deps: SessionHandoffDeps): SessionHandoff {
  const manager = deps.manager;
  const findRuntime = deps.findRuntime;
  const ejectExitWaitMs = deps.ejectExitWaitMs;
  const reserveTurn = deps.reserveTurn;
  const endQueuedTurn = deps.endQueuedTurn;
  const endOpenTurns = deps.endOpenTurns;
  const scheduleResize = deps.scheduleResize;

  return {
    yankSession: (id, prompt) => {
      const session = manager.sessions.find((x) => x.id === id);

      if (session === undefined) {
        return 'missing';
      }

      const adapter = manager.findSessionAdapter(session);

      if (adapter === null || adapter.headless === null) {
        return 'unsupported';
      }

      if (!hasResumableTranscript(manager, id, manager.findSessionAdapter)) {
        return 'no_transcript';
      }

      manager.requireExecution(session, 'kill');
      manager.requireExecution(session, 'headless');

      requireSessionPluginDirs(manager, session, adapter);

      const terminal = session.pty;
      const yanked = manager.yankHeadless(id);

      if (yanked === null || terminal === null) {
        return 'missing';
      }

      endOpenTurns(id, EJECTED_END);

      const runtime = findRuntime(id);

      if (runtime === undefined) {
        return 'missing';
      }

      const turn = reserveTurn(id, prompt);

      // Every queued turn would resume the agent session, so none outlives a handoff that fails.
      const endQueuedTurns = (end: TurnEnd): void => {
        // Ending a turn takes it out of the queue, so the numbers are read first.
        const numbers = runtime.queuedTurns.map((queued) => queued.number);

        for (const number of numbers) {
          endQueuedTurn(id, number, end);
        }
      };

      runEjectHandoff({
        terminal,
        exitWaitMs: ejectExitWaitMs,
        runtime,
        onExited: () => {
          turn.write();
        },
        onAlive: () => {
          endQueuedTurns(UNRESUMED_END);

          manager.updateSurfaceState(id, 'error', UNRESUMED_MESSAGE);
        },
        onCancelled: () => {
          endQueuedTurns(EJECTED_END);
        },
      });

      return 'ok';
    },

    adoptSession: async (id, cols, rows, access) => {
      if (!hasResumableTranscript(manager, id, (session) => manager.findAdapter(session.agent))) {
        return 'no_transcript';
      }

      const listed = manager.sessions.find((session) => session.id === id);

      if (listed !== undefined) {
        manager.requireAgentTarget(listed.agent, listed.target);

        requireSessionPluginDirs(manager, listed, manager.findAdapter(listed.agent));
      }

      // The terminal resumes the agent session that the turn's process holds, so it waits for
      // that process to exit.
      await findRuntime(id)?.stopHeadlessRun('end');

      const adopted = await manager.adoptTerminal(id, cols, rows, {
        canProceed: () => access === null || isTreeInReach(manager.sessions, id, access),
      });

      if (adopted === null) {
        return 'missing';
      }

      scheduleResize(id);

      return 'ok';
    },
  };
}
