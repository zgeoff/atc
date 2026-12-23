import type { SessionID, TurnEnd } from '@atcx/contract';
import { systemClock } from '@zgeoff/std';
import { STOPPED_END } from './constants';
import type { SessionRuntime } from './create-session-runtime';

export type SettleScheduler = (onTimeout: () => void, delayMs: number) => () => void;

interface EjectHandoffParams {
  readonly sessionID: SessionID;
  readonly settleMs: number;
  readonly runtime: SessionRuntime;
  readonly runQueuedTurns: (sessionID: SessionID) => void;
  readonly endQueuedTurns: (sessionID: SessionID, end: TurnEnd) => void;

  readonly scheduleSettle?: SettleScheduler | undefined;
}

// Holds the session's queue until the session-end report or the settle timeout. Resuming an agent
// session while its old process is still shutting down corrupts the handoff.
export function runEjectHandoff(params: EjectHandoffParams): void {
  const scheduleSettle = params.scheduleSettle ?? systemClock.schedule;
  const runtime = params.runtime;

  // The adopts that start a terminal for the session, each of which holds the queue until its
  // launch ends.
  let adoptingCount = 0;
  let cancelSettle: (() => void) | null = null;

  const tryRelease = (): boolean => {
    if (runtime.pendingEject !== pending) {
      return false;
    }

    runtime.pendingEject = null;
    cancelSettle?.();

    return true;
  };

  const stop = (): void => {
    if (runtime.pendingEject === pending) {
      params.endQueuedTurns(params.sessionID, STOPPED_END);
    }
  };

  const pending = {
    settle: () => {
      if (adoptingCount === 0 && tryRelease()) {
        params.runQueuedTurns(params.sessionID);
      }
    },

    // The hold outlives a stop, because the ejected terminal's agent can still be shutting down
    // when a later submit reopens the session.
    stop,
    cancel: () => {
      tryRelease();
    },

    // A turn that started during the launch would resume the conversation beside the new terminal.
    // The queued turns end only once a terminal runs, since the adopter can still refuse.
    adopt: () => {
      adoptingCount += 1;
      cancelSettle?.();
      cancelSettle = null;

      let isEnded = false;

      return (isAdopted: boolean) => {
        if (isEnded) {
          return;
        }

        isEnded = true;
        adoptingCount -= 1;

        if (isAdopted) {
          stop();
          tryRelease();
        } else if (adoptingCount === 0 && runtime.pendingEject === pending) {
          cancelSettle = scheduleSettle(pending.settle, params.settleMs);
        }
      };
    },
  };

  runtime.pendingEject = pending;
  cancelSettle = scheduleSettle(pending.settle, params.settleMs);
}
