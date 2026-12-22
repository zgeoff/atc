import type { SessionID } from '@atcx/contract';
import { ignoreRejection, systemClock } from '@zgeoff/std';
import type { SessionRuntime } from './create-session-runtime';

export type SettleScheduler = (onTimeout: () => void, delayMs: number) => () => void;

interface EjectHandoffParams {
  readonly sessionID: SessionID;
  readonly prompt: string;
  readonly settleMs: number;
  readonly runtime: SessionRuntime;
  readonly queueTurn: (sessionID: SessionID, prompt: string) => void;

  readonly scheduleSettle?: SettleScheduler | undefined;
}

export function runEjectHandoff(params: EjectHandoffParams): void {
  const settled = Promise.withResolvers<void>();
  const scheduleSettle = params.scheduleSettle ?? systemClock.schedule;
  const cancelSettle = scheduleSettle(settled.resolve, params.settleMs);

  params.runtime.pendingEject = settled.resolve;

  ignoreRejection(
    (async () => {
      // Resuming an agent session while its old process is still shutting down corrupts the handoff.
      await settled.promise;

      cancelSettle();

      params.runtime.pendingEject = null;

      params.queueTurn(params.sessionID, params.prompt);
    })(),
    'the wait only resolves, and queueTurn logs a turn it cannot queue',
  );
}
