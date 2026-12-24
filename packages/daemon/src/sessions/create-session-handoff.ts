import type { SessionID, TurnEnd } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { toSettledResult } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { TargetAccess } from '../auth/build-target-access-from-grants';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import type { EjectedTurn } from '../types';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import type { SessionTurns } from './create-session-turns';
import { hasResumableTranscript } from './has-resumable-transcript';
import { pickEjectRefusal } from './pick-eject-refusal';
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
    | 'background'
    | 'log'
  >;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;

  readonly ejectExitWaitMs: number;

  readonly turns: Pick<
    SessionTurns,
    'reserveTurn' | 'endQueuedTurn' | 'endOpenTurns' | 'runQueuedTurns'
  >;

  readonly scheduleResize: (sessionID: SessionID) => void;
}

export interface SessionHandoff {
  // Resolves once the store holds the handoff turn, without waiting for the terminal's exit. It
  // rejects with the store's error when that write fails, after the terminal is killed.
  readonly yankSession: (
    id: SessionID,
    prompt: string,
  ) => Promise<EjectedTurn | 'missing' | 'unsupported' | 'no_transcript'>;

  readonly adoptSession: (
    id: SessionID,
    cols: number,
    rows: number,
    access: TargetAccess | null,
  ) => Promise<'ok' | 'missing' | 'no_transcript'>;
}

type FailedEnd = Extract<TurnEnd, { readonly kind: 'failed' }>;

const EJECTED_END: TurnEnd = {
  kind: 'failed',
  reason: 'stopped',
  detail: 'the turn was stopped',
  usage: null,
};

const UNRESUMED_END: FailedEnd = {
  kind: 'failed',
  reason: 'process_lost',
  detail: 'the terminal process did not exit, so the session was not resumed',
  usage: null,
};

const UNSTORED_END: FailedEnd = {
  kind: 'failed',
  reason: 'process_lost',
  detail: 'the eject could not store its turn, so the session was not resumed',
  usage: null,
};

export function createSessionHandoff(deps: SessionHandoffDeps): SessionHandoff {
  const manager = deps.manager;
  const findRuntime = deps.findRuntime;
  const ejectExitWaitMs = deps.ejectExitWaitMs;
  const turns = deps.turns;
  const scheduleResize = deps.scheduleResize;

  return {
    yankSession: async (id, prompt) => {
      const session = manager.sessions.find((x) => x.id === id);

      if (session === undefined) {
        return 'missing';
      }

      const adapter = manager.findSessionAdapter(session);
      const runtime = findRuntime(id);
      const terminal = session.pty;

      // Every refusal comes before the kill, so a refused eject leaves the terminal running.
      const refusal = pickEjectRefusal({
        hasHeadless: adapter !== null && adapter.headless !== null,
        hasResumableTranscript: hasResumableTranscript(manager, id, manager.findSessionAdapter),
        hasRuntime: runtime !== undefined,
        hasTerminal: terminal !== null,
      });

      if (refusal !== null || adapter === null || runtime === undefined || terminal === null) {
        return refusal ?? 'missing';
      }

      manager.requireExecution(session, 'kill');
      manager.requireExecution(session, 'headless');

      requireSessionPluginDirs(manager, session, adapter);

      const yanked = manager.yankHeadless(id);

      if (yanked === null) {
        return 'missing';
      }

      turns.endOpenTurns(id, EJECTED_END);

      // The handoff turn takes its queue place at the eject, so no turn submitted later starts
      // ahead of it.
      const writeHandoffTurn = turns.reserveTurn(id, prompt);
      const handoffTurn = runtime.queuedTurns.at(-1);
      const isHandoffStored = Promise.withResolvers<boolean>();

      // Every queued turn would resume the agent session, so none outlives a failed handoff. Each
      // end waits for the handoff turn's write, so no end reaches a turn the store does not hold.
      const endQueuedTurns = (end: TurnEnd): void => {
        const ended = runtime.queuedTurns.splice(0);

        manager.background.run(`turn event=unended session=${id}`, async () => {
          const isStored = await isHandoffStored.promise;

          for (const queued of ended) {
            if (queued !== handoffTurn || isStored) {
              turns.endQueuedTurn(id, queued.number, end);
            }
          }
        });
      };

      const failHandoff = (end: FailedEnd): void => {
        endQueuedTurns(end);

        manager.updateSurfaceState(id, 'error', `eject failed: ${end.detail}`);
      };

      const write = runEjectHandoff({
        terminal,
        exitWaitMs: ejectExitWaitMs,
        runtime,
        writeTurn: () => writeHandoffTurn(null),

        onExited: () => {
          turns.runQueuedTurns(id);
        },
        onAlive: () => {
          failHandoff(UNRESUMED_END);
        },
        onUnstored: () => {
          failHandoff(UNSTORED_END);
        },
        onCancelled: () => {
          endQueuedTurns(EJECTED_END);
        },

        // A stopped session keeps its own state, so only the turns submitted after the stop learn
        // that the terminal never exited.
        onReleased: (outcome) => {
          match(outcome)
            .with('exited', () => {
              turns.runQueuedTurns(id);
            })
            .with('alive', () => {
              endQueuedTurns(UNRESUMED_END);
            })
            .exhaustive();
        },
        onLateExit: () => {
          turns.runQueuedTurns(id);
        },
      });

      const handoffWriteResult = await toSettledResult(write);

      isHandoffStored.resolve(handoffWriteResult.status === 'fulfilled');

      // The handoff settles the session's state; the eject only answers the write.
      return match(handoffWriteResult)
        .with({ status: 'fulfilled' }, (fulfilled) => ({ turn: fulfilled.value }))
        .with({ status: 'rejected' }, (rejected) => {
          manager.log(
            `atc could not store the handoff turn of session ${id}: ${rejected.reason instanceof Error ? rejected.reason.message : String(rejected.reason)}`,
          );

          throw rejected.reason;
        })
        .exhaustive();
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

      const runtime = findRuntime(id);

      // The terminal resumes the agent session that an ejected terminal's process or a turn's
      // process holds, so it waits for that process to exit. An eject's handoff turn would run
      // after the terminal, so it goes.
      runtime?.cancelEject?.();

      await runtime?.ejectedTerminalExit;

      // A process that outlived its forced kill keeps the guard until it exits.
      if (runtime !== undefined && runtime.ejectedTerminalExit !== null) {
        throw new AtcError(
          'target_unavailable',
          `the ejected terminal of session ${id} is still running after a forced kill, so no terminal starts beside it; adopt the session again once that process has exited or been stopped on its host`,
        );
      }

      await runtime?.stopHeadlessRun('end');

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
