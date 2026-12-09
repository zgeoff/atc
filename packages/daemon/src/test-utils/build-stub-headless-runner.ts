import type { HeadlessRunEvents, HeadlessRunRequest, HeadlessRunner } from '@atc/plugin-api';
import type { TurnEnd } from '@atcx/contract';

interface StubHeadlessRun {
  readonly request: HeadlessRunRequest;

  readonly events: HeadlessRunEvents;
  stopped: boolean;
}

interface StubHeadlessRunner {
  readonly runner: HeadlessRunner;

  readonly runs: readonly StubHeadlessRun[];

  readonly waitForRun: (index: number) => Promise<StubHeadlessRun>;

  // The next run reports this end before the runner returns.
  readonly endNextRunWith: (end: TurnEnd) => void;

  // The next run throws this error before the runner returns.
  readonly throwOnNextRun: (error: Error) => void;
}

export function buildStubHeadlessRunner(): StubHeadlessRunner {
  const runs: StubHeadlessRun[] = [];
  const started: PromiseWithResolvers<StubHeadlessRun>[] = [];
  let nextEnd: TurnEnd | null = null;
  let nextError: Error | null = null;

  const getStarted = (index: number) => {
    started[index] ??= Promise.withResolvers<StubHeadlessRun>();

    return started[index];
  };

  return {
    runner: (request, events) => {
      const run: StubHeadlessRun = { request, events, stopped: false };

      runs.push(run);

      getStarted(runs.length - 1).resolve(run);

      if (nextError !== null) {
        const error = nextError;

        nextError = null;
        throw error;
      }

      if (nextEnd !== null) {
        const end = nextEnd;

        nextEnd = null;

        events.onEnd(end);
      }

      return {
        stop: () => {
          run.stopped = true;
        },
      };
    },
    runs,
    waitForRun: (index) => getStarted(index).promise,
    endNextRunWith: (end) => {
      nextEnd = end;
    },
    throwOnNextRun: (error) => {
      nextError = error;
    },
  };
}
