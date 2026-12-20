import { runHostStateReads } from './run-host-state-reads';

type HostStateManager = Parameters<typeof runHostStateReads>[0];

const HOST_STATE_READ_MS = 15 * 1000;

// Starts the reads on a timer, one round at a time, and returns the function that stops them.
export function startHostStateReads(manager: HostStateManager): () => void {
  let isReading = false;
  let isStopped = false;

  const runRound = async (): Promise<void> => {
    if (isReading) {
      return;
    }

    isReading = true;

    try {
      await runHostStateReads(manager, { isStopped: () => isStopped });
    } finally {
      isReading = false;
    }
  };

  const timer = setInterval(() => {
    void runRound();
  }, HOST_STATE_READ_MS);

  timer.unref();

  return () => {
    isStopped = true;

    clearInterval(timer);
  };
}
