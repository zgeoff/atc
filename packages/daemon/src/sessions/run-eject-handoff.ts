import type { HarnessHandle } from '@atc/plugin-api';
import { ignoreRejection, toSettledResult } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { SessionRuntime } from './create-session-runtime';
import { pickEjectOutcome } from './pick-eject-outcome';
import { pickTerminalExitOutcome } from './pick-terminal-exit-outcome';
import type { TerminalExitOutcome } from './types';
import { waitForKilledExit } from './wait-for-killed-exit';

interface EjectHandoffParams {
  readonly terminal: Pick<HarnessHandle, 'waitForExit' | 'killForced'>;
  readonly exitWaitMs: number;
  readonly runtime: SessionRuntime;

  // An exit keeps the guard until the handoff turn's write settles, so neither an earlier queued
  // turn nor an adopt's terminal starts while that write may still start the handoff turn.
  readonly stored: Promise<unknown>;

  readonly onExited: () => void;
  readonly onAlive: () => void;

  // A cancel calls onCancelled before it returns; the handoff still waits for the terminal's
  // exit, then calls onReleased.
  readonly onCancelled: () => void;
  readonly onReleased: (outcome: TerminalExitOutcome) => void;

  // A terminal that outlived its forced kill holds every turn until it exits.
  readonly onLateExit: () => void;
}

export function runEjectHandoff(params: EjectHandoffParams): void {
  const runtime = params.runtime;
  const cancelled = Promise.withResolvers<'cancelled'>();
  const settled = Promise.withResolvers<TerminalExitOutcome>();
  let isCancelled = false;

  // The cancel ends the queued turns at once, so a turn submitted after it stays.
  const cancel = (): void => {
    if (runtime.cancelEject === cancel) {
      runtime.cancelEject = null;
    }

    isCancelled = true;

    params.onCancelled();
    cancelled.resolve('cancelled');
  };

  runtime.cancelEject = cancel;
  runtime.ejectedTerminalExit = settled.promise;

  // Resuming an agent session while its old process is still shutting down corrupts the handoff,
  // and the agent reports its session's end before its process exits.
  const exit = toSettledResult(waitForKilledExit(params.terminal, params.exitWaitMs));

  const release = (): void => {
    if (runtime.ejectedTerminalExit === settled.promise) {
      runtime.ejectedTerminalExit = null;
    }
  };

  // The process may still hold the agent session, so the guard stays until it exits. A disposed
  // runtime drops the guard, which ends the watch.
  const watchLateExit = async (): Promise<void> => {
    if (runtime.ejectedTerminalExit !== settled.promise) {
      return;
    }

    const waited = await toSettledResult(params.terminal.waitForExit(params.exitWaitMs));

    await match(waited)
      .with({ status: 'fulfilled', value: true }, async () => {
        await params.stored;

        if (runtime.ejectedTerminalExit === settled.promise) {
          release();

          params.onLateExit();
        }
      })
      .with({ status: 'fulfilled', value: false }, watchLateExit)
      .with({ status: 'rejected' }, (rejected) => {
        throw rejected.reason;
      })
      .exhaustive();
  };

  // On an exit the guard goes first, so a turn that the outcome stores can start.
  const settle = async (outcome: TerminalExitOutcome, dispatch: () => void): Promise<void> => {
    if (outcome === 'exited') {
      await params.stored;

      release();
    }

    dispatch();

    settled.resolve(outcome);

    if (outcome === 'alive') {
      ignoreRejection(
        watchLateExit(),
        'a wait that cannot read the process leaves its turns held, and adopt refuses',
      );
    }
  };

  ignoreRejection(
    (async () => {
      const raced = await Promise.race([exit, cancelled.promise]);

      if (runtime.cancelEject === cancel) {
        runtime.cancelEject = null;
      }

      await match(pickEjectOutcome(raced, isCancelled))
        .with('cancelled', async () => {
          const exited = await exit;

          const outcome = pickTerminalExitOutcome(exited);

          await settle(outcome, () => {
            params.onReleased(outcome);
          });
        })
        .with('exited', (outcome) => settle(outcome, params.onExited))
        .with('alive', (outcome) => settle(outcome, params.onAlive))
        .exhaustive();
    })(),
    'the wait only resolves, and each outcome logs what it cannot record',
  );
}
