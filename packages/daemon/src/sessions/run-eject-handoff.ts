import type { HarnessHandle } from '@atc/plugin-api';
import type { SessionID } from '@atcx/contract';
import { ignoreRejection, toSettledResult } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { SessionRuntime } from './create-session-runtime';
import { waitForKilledExit } from './wait-for-killed-exit';

interface EjectHandoffParams {
  readonly sessionID: SessionID;
  readonly prompt: string;
  readonly terminal: Pick<HarnessHandle, 'waitForExit' | 'killForced'>;
  readonly exitWaitMs: number;
  readonly runtime: SessionRuntime;
  readonly queueTurn: (sessionID: SessionID, prompt: string) => void;
  readonly failHandoff: (sessionID: SessionID, message: string) => void;
}

type EjectOutcome = 'exited' | 'alive' | 'disposed';

const EJECT_ALIVE_MESSAGE =
  'eject failed: the terminal process did not exit, so the session was not resumed';

export function runEjectHandoff(params: EjectHandoffParams): void {
  const disposed = Promise.withResolvers<EjectOutcome>();

  const release = (): void => {
    disposed.resolve('disposed');
  };

  params.runtime.pendingEject = release;

  ignoreRejection(
    (async () => {
      // Resuming an agent session while its old process is still shutting down corrupts the
      // handoff, and a session-end report or a timer proves no exit.
      const exit = (async (): Promise<EjectOutcome> => {
        const exited = await toSettledResult(waitForKilledExit(params.terminal, params.exitWaitMs));

        return exited.status === 'fulfilled' && exited.value ? 'exited' : 'alive';
      })();

      const outcome = await Promise.race([exit, disposed.promise]);

      if (params.runtime.pendingEject === release) {
        params.runtime.pendingEject = null;
      }

      match(outcome)
        .with('exited', () => {
          params.queueTurn(params.sessionID, params.prompt);
        })
        .with('alive', () => {
          params.failHandoff(params.sessionID, EJECT_ALIVE_MESSAGE);
        })
        .with('disposed', () => {})
        .exhaustive();
    })(),
    'the wait only resolves, and queueTurn logs a turn it cannot queue',
  );
}
