import type { HarnessHandle } from '@atc/plugin-api';
import { ignoreRejection, toSettledResult } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { SessionRuntime } from './create-session-runtime';
import { waitForKilledExit } from './wait-for-killed-exit';

interface EjectHandoffParams {
  readonly terminal: Pick<HarnessHandle, 'waitForExit' | 'killForced'>;
  readonly exitWaitMs: number;
  readonly runtime: SessionRuntime;

  readonly onExited: () => void;
  readonly onAlive: () => void;
  readonly onCancelled: () => void;
}

type EjectOutcome = 'exited' | 'alive' | 'cancelled';

export function runEjectHandoff(params: EjectHandoffParams): void {
  const runtime = params.runtime;
  const cancelled = Promise.withResolvers<EjectOutcome>();
  let isCancelled = false;

  const cancel = (): void => {
    isCancelled = true;

    cancelled.resolve('cancelled');
  };

  runtime.cancelEject = cancel;

  ignoreRejection(
    (async () => {
      // Resuming an agent session while its old process is still shutting down corrupts the
      // handoff, and the agent reports its session's end before its process exits.
      const exit = (async (): Promise<EjectOutcome> => {
        const exited = await toSettledResult(waitForKilledExit(params.terminal, params.exitWaitMs));

        return match(exited)
          .with({ status: 'fulfilled', value: true }, () => 'exited' as const)
          .with(
            { status: 'fulfilled', value: false },
            { status: 'rejected' },
            () => 'alive' as const,
          )
          .exhaustive();
      })();

      const raced = await Promise.race([exit, cancelled.promise]);

      if (runtime.cancelEject === cancel) {
        runtime.cancelEject = null;
      }

      // A cancel can land after the exit wins the race and before this line runs.
      const outcome = isCancelled ? 'cancelled' : raced;

      match(outcome)
        .with('exited', () => {
          params.onExited();
        })
        .with('alive', () => {
          params.onAlive();
        })
        .with('cancelled', () => {
          params.onCancelled();
        })
        .exhaustive();
    })(),
    'the wait only resolves, and each outcome logs what it cannot record',
  );
}
