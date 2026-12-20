import type { Clock } from '@zgeoff/std';
import { collectHostStateReads } from './collect-host-state-reads';
import { runHostStateReads } from './run-host-state-reads';
import type { HostStateManager } from './run-host-state-reads';

export interface HostStateReads {
  // Starts the reads when a host holds a headless session to follow and none are due.
  readonly arm: () => void;

  // Starts no further read, aborts the read under way, and settles once it has.
  readonly stop: () => Promise<void>;
}

const HOST_STATE_READ_MS = 15 * 1000;

// Each pass starts a full interval after the last one settled, and passes go on only while a host
// holds a headless session to follow, so a daemon with none keeps no timer.
export function startHostStateReads(
  manager: HostStateManager,
  clock: Pick<Clock, 'schedule'>,
): HostStateReads {
  const failingHosts = new Set<string>();

  let cancelNext: (() => void) | null = null;
  let active: Promise<void> | null = null;

  const stopped = new AbortController();

  const scheduleNext = (): void => {
    if (stopped.signal.aborted || cancelNext !== null || active !== null) {
      return;
    }

    cancelNext = clock.schedule(() => {
      cancelNext = null;
      active = runPass();
    }, HOST_STATE_READ_MS);
  };

  const runPass = async (): Promise<void> => {
    let isWatching = true;

    try {
      isWatching = await runHostStateReads(manager, {
        clock,
        signal: stopped.signal,
        failingHosts,
      });
    } catch (error) {
      manager.log(
        `atc could not finish reading the state of its headless sessions' hosts: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      active = null;
    }

    if (isWatching) {
      scheduleNext();
    }
  };

  return {
    arm: () => {
      const plan = collectHostStateReads(
        manager.sessions,
        (session) => manager.findProvider(session)?.readHostState !== undefined,
      );

      if (plan.isWatching) {
        scheduleNext();
      }
    },

    stop: async () => {
      stopped.abort();
      cancelNext?.();
      cancelNext = null;

      await active;
    },
  };
}
