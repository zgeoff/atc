import type { SessionID, TurnEnd } from '@atcx/contract';
import type { TargetAccess } from '../auth/build-target-access-from-grants';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import { hasResumableTranscript } from './has-resumable-transcript';
import { requireSessionPluginDirs } from './require-session-plugin-dirs';
import { runEjectHandoff } from './run-eject-handoff';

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

  // How long an eject waits for the terminal's process to exit, before and after a forced kill.
  readonly ejectExitWaitMs: number;

  readonly queueTurn: (sessionID: SessionID, prompt: string) => void;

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

export function createSessionHandoff(deps: SessionHandoffDeps): SessionHandoff {
  const manager = deps.manager;
  const findRuntime = deps.findRuntime;
  const ejectExitWaitMs = deps.ejectExitWaitMs;
  const queueTurn = deps.queueTurn;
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

      runEjectHandoff({
        sessionID: id,
        prompt,
        terminal,
        exitWaitMs: ejectExitWaitMs,
        runtime,
        queueTurn,
        failHandoff: (sessionID, message) => {
          manager.updateSurfaceState(sessionID, 'error', message);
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
