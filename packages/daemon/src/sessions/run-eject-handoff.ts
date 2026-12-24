import type { HarnessHandle } from '@atc/plugin-api';
import { ignoreRejection, toSettledResult } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { SessionRuntime } from './create-session-runtime';
import { pickEjectOutcome } from './pick-eject-outcome';
import { pickHandoffSettlement } from './pick-handoff-settlement';
import { pickTerminalExitOutcome } from './pick-terminal-exit-outcome';
import type { TerminalExitOutcome } from './types';
import { waitForKilledExit } from './wait-for-killed-exit';

interface EjectHandoffParams {
  readonly terminal: Pick<HarnessHandle, 'waitForExit' | 'killForced'>;
  readonly exitWaitMs: number;
  readonly runtime: SessionRuntime;

  // Stores the handoff turn. The handoff starts the write once the exit guard is set, so the
  // stored turn waits for the exit. Until a cancel, the guard and the cancel stay until the write
  // settles, stored or refused, since only then is the turn's fate known.
  readonly writeTurn: () => Promise<number>;

  readonly onExited: () => void;
  readonly onAlive: () => void;

  // The terminal exited, and the store refused the handoff turn.
  readonly onUnstored: () => void;

  // A cancel calls onCancelled before it returns; the handoff still waits for the terminal's
  // exit, not the turn's write, then calls onReleased.
  readonly onCancelled: () => void;
  readonly onReleased: (outcome: TerminalExitOutcome) => void;

  // A terminal that outlived its forced kill holds every turn until it exits.
  readonly onLateExit: () => void;
}

// Settles the handoff once, from the terminal's exit and the turn's write, and answers that write.
export function runEjectHandoff(params: EjectHandoffParams): Promise<number> {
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

  const dropCancel = (): void => {
    if (runtime.cancelEject === cancel) {
      runtime.cancelEject = null;
    }
  };

  runtime.cancelEject = cancel;
  runtime.ejectedTerminalExit = settled.promise;

  const write = params.writeTurn();
  const handoffWriteSettled = toSettledResult(write);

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
      .with({ status: 'fulfilled', value: true }, () => {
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
  const settle = (outcome: TerminalExitOutcome, dispatch: () => void): void => {
    if (outcome === 'exited') {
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

      // A terminal that outlives its forced kill fails the handoff at once, whatever the write.
      if (pickEjectOutcome(raced, isCancelled) === 'alive') {
        dropCancel();
        settle('alive', params.onAlive);

        return;
      }

      const exited = await exit;

      const outcome = pickTerminalExitOutcome(exited);

      // A cancel takes the turns back, so a cancel before or during the wait for the turn's write
      // settles the handoff on the exit alone, and an adopt answers at once even while the write
      // stalls.
      const writeOrCancel = await Promise.race([handoffWriteSettled, cancelled.promise]);

      const isStored = writeOrCancel !== 'cancelled' && writeOrCancel.status === 'fulfilled';

      dropCancel();

      match(pickHandoffSettlement(isCancelled, isStored))
        .with('released', () => {
          settle(outcome, () => {
            params.onReleased(outcome);
          });
        })
        .with('exited', () => {
          settle(outcome, params.onExited);
        })
        .with('unstored', () => {
          settle(outcome, params.onUnstored);
        })
        .exhaustive();
    })(),
    'the wait only resolves, and each outcome logs what it cannot record',
  );

  return write;
}
