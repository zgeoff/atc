import type { SessionID, TurnEnd } from '@atcx/contract';
import type { TargetAccess } from '../auth/build-target-access-from-grants';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import { hasResumableTranscript } from './has-resumable-transcript';
import { requireSessionPluginDirs } from './require-session-plugin-dirs';
import { requireTerminalAgent } from './require-terminal-agent';
import { runEjectHandoff } from './run-eject-handoff';
import type { SettleScheduler } from './run-eject-handoff';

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
  >;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;

  readonly ejectSettleMs: number;
  readonly scheduleEjectSettle: SettleScheduler;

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
  const ejectSettleMs = deps.ejectSettleMs;
  const scheduleEjectSettle = deps.scheduleEjectSettle;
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

      const yanked = manager.yankHeadless(id);

      if (yanked === null) {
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
        settleMs: ejectSettleMs,
        scheduleSettle: scheduleEjectSettle,
        runtime,
        queueTurn,
      });

      return 'ok';
    },

    adoptSession: async (id, cols, rows, access) => {
      if (!hasResumableTranscript(manager, id, (session) => manager.findAdapter(session.agent))) {
        return 'no_transcript';
      }

      const listed = manager.sessions.find((session) => session.id === id);

      if (listed !== undefined) {
        const adapter = manager.findAdapter(listed.agent);

        manager.requireAgentTarget(listed.agent, listed.target);

        if (adapter !== null) {
          requireTerminalAgent(adapter);
        }

        requireSessionPluginDirs(manager, listed, adapter);
      }

      // The terminal resumes the agent session that the turn's process holds, so it waits for
      // that process to exit.
      await findRuntime(id)?.stopHeadlessRun('end');

      const adopted = await manager.adoptTerminal(
        id,
        cols,
        rows,
        () => access === null || isTreeInReach(manager.sessions, id, access),
      );

      if (adopted === null) {
        return 'missing';
      }

      scheduleResize(id);

      return 'ok';
    },
  };
}
