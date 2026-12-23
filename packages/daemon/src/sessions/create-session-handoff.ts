import type { SessionID, TurnEnd } from '@atcx/contract';
import type { TargetAccess } from '../auth/build-target-access-from-grants';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import { STOPPED_END } from './constants';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import type { SessionTurns } from './create-session-turns';
import { hasResumableTranscript } from './has-resumable-transcript';
import { pickEjectRefusal } from './pick-eject-refusal';
import type { EjectRefusal } from './pick-eject-refusal';
import { requireSessionPluginDirs } from './require-session-plugin-dirs';
import { runEjectHandoff } from './run-eject-handoff';
import type { SettleScheduler } from './run-eject-handoff';
import { toDaemonError } from './to-daemon-error';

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

  readonly turns: Pick<
    SessionTurns,
    'addHandoffTurn' | 'endQueuedTurn' | 'endQueuedTurns' | 'runQueuedTurns' | 'endOpenTurns'
  >;

  readonly scheduleResize: (sessionID: SessionID) => void;
}

export interface SessionHandoff {
  // The caller's access can change while the eject stores its turn, so it is checked again before
  // the terminal is killed.
  readonly yankSession: (
    id: SessionID,
    prompt: string,
    canProceed: () => boolean,
  ) => Promise<{ readonly turn: number } | EjectRefusal>;

  readonly adoptSession: (
    id: SessionID,
    cols: number,
    rows: number,
    access: TargetAccess | null,
  ) => Promise<'ok' | 'missing' | 'no_transcript'>;
}

const UNEJECTED_END: TurnEnd = {
  kind: 'failed',
  reason: 'stopped',
  detail: 'the session left its terminal before the eject',
  usage: null,
};

export function createSessionHandoff(deps: SessionHandoffDeps): SessionHandoff {
  const manager = deps.manager;
  const findRuntime = deps.findRuntime;
  const ejectSettleMs = deps.ejectSettleMs;
  const scheduleEjectSettle = deps.scheduleEjectSettle;
  const turns = deps.turns;
  const scheduleResize = deps.scheduleResize;

  const pickRefusal = (
    id: SessionID,
    pty: unknown,
    canProceed: () => boolean,
  ): EjectRefusal | null => {
    const session = manager.sessions.find((x) => x.id === id);
    const adapter = session === undefined ? null : manager.findSessionAdapter(session);

    return pickEjectRefusal({
      isListed: session !== undefined && findRuntime(id) !== undefined,
      canProceed: canProceed(),
      hasHeadless: adapter !== null && adapter.headless !== null,
      isResumable: hasResumableTranscript(manager, id, manager.findSessionAdapter),
      hasSameTerminal:
        session !== undefined &&
        session.pty !== null &&
        session.pty === pty &&
        session.agentSessionID !== undefined,
    });
  };

  const endTerminalTurns = (id: SessionID, runtime: SessionRuntime, handoffTurn: number) => {
    // A line submitted to the terminal that its agent never reported is ended with the terminal,
    // so the handoff turn runs first.
    for (const queued of runtime.queuedTurns.filter((x) => x.number !== handoffTurn)) {
      turns.endQueuedTurn(id, queued.number, STOPPED_END);
    }

    // The ejected terminal reports no exit of its own, so its running turn ends here.
    turns.endOpenTurns(id, STOPPED_END);
  };

  const writeHandoffTurn = async (id: SessionID, prompt: string): Promise<number> => {
    try {
      return await turns.addHandoffTurn(id, prompt);
    } catch (error) {
      throw toDaemonError(error);
    }
  };

  return {
    yankSession: async (id, prompt, canProceed) => {
      const session = manager.sessions.find((x) => x.id === id);
      const pty = session?.pty ?? null;
      const refusal = pickRefusal(id, pty, canProceed);
      const runtime = findRuntime(id);

      if (refusal !== null || session === undefined || runtime === undefined) {
        return refusal ?? 'missing';
      }

      manager.requireExecution(session, 'kill');
      manager.requireExecution(session, 'headless');

      requireSessionPluginDirs(manager, session, manager.findSessionAdapter(session));

      const attempt = Promise.withResolvers<void>();

      runtime.ejecting = attempt.promise;

      try {
        // The turn is stored while the terminal runs, so a store that fails leaves the terminal be.
        const turn = await writeHandoffTurn(id, prompt);

        // The terminal can exit, another can replace it, or the caller can lose the session, while
        // the turn is stored.
        const lateRefusal = pickRefusal(id, pty, canProceed);

        if (lateRefusal !== null) {
          if (runtime.queuedTurns.some((queued) => queued.number === turn)) {
            turns.endQueuedTurn(id, turn, UNEJECTED_END);
          }

          return lateRefusal;
        }

        if (manager.yankHeadless(id) === null) {
          throw new Error(`session ${id} kept its terminal after the eject's checks`);
        }

        endTerminalTurns(id, runtime, turn);

        runEjectHandoff({
          sessionID: id,
          settleMs: ejectSettleMs,
          scheduleSettle: scheduleEjectSettle,
          runtime,
          runQueuedTurns: turns.runQueuedTurns,
          endQueuedTurns: turns.endQueuedTurns,
        });

        return { turn };
      } finally {
        // A later eject of the same session can have set its own store write meanwhile.
        if (runtime.ejecting === attempt.promise) {
          runtime.ejecting = null;
        }

        attempt.resolve();
      }
    },

    adoptSession: async (id, cols, rows, access) => {
      if (!hasResumableTranscript(manager, id, (session) => manager.findAdapter(session.agent))) {
        return 'no_transcript';
      }

      const canProceed = () => access === null || isTreeInReach(manager.sessions, id, access);

      if (!canProceed()) {
        return 'missing';
      }

      const listed = manager.sessions.find((session) => session.id === id);

      if (listed !== undefined) {
        manager.requireAgentTarget(listed.agent, listed.target);

        requireSessionPluginDirs(manager, listed, manager.findAdapter(listed.agent));
      }

      // The terminal resumes the agent session that the turn's process holds, so it waits for
      // that process to exit.
      await findRuntime(id)?.stopHeadlessRun('end');

      if (!canProceed()) {
        return 'missing';
      }

      // The wait holds an eject's queued turns while the terminal starts, and ends them once it
      // runs, since a terminal that runs takes the conversation whatever the access is by then.
      // An eject of the new terminal can start while it launches; a replaced wait does nothing.
      const endLaunch = findRuntime(id)?.pendingEject?.adopt();
      let isAdopted = false;

      try {
        isAdopted = (await manager.adoptTerminal(id, cols, rows, { canProceed })) !== null;
      } finally {
        endLaunch?.(isAdopted);
      }

      if (!isAdopted) {
        return 'missing';
      }

      scheduleResize(id);

      return 'ok';
    },
  };
}
