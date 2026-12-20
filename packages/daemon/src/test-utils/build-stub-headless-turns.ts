import type {
  HeadlessCapability,
  ProcessHandle,
  ProcessSpec,
  TurnPlan,
  TurnReading,
  TurnRequest,
} from '@atc/plugin-api';
import type { TurnEnd, TurnUsage } from '@atcx/contract';
import invariant from 'tiny-invariant';

export interface StubHeadlessTurn {
  readonly request: TurnRequest;
  readonly spec: ProcessSpec;
  readonly isKilled: () => boolean;

  // Writes a line that the stub's reader reads back as this reading.
  readonly writeReading: (reading: TurnReading) => void;
  readonly writeLine: (line: string) => void;
  readonly exit: (exitCode: number | null) => void;

  // Ends the process as a provider that lost its connection to it does, with no exit seen.
  readonly lose: () => void;
}

interface StubHeadlessTurns {
  // The adapter's capability: a turn's command is the stub harness, and its reader reads the lines
  // a turn's writeReading wrote.
  readonly headless: HeadlessCapability;

  // The provider's process start, which records each turn and runs nothing.
  readonly startProcess: (spec: ProcessSpec) => ProcessHandle;

  readonly turns: readonly StubHeadlessTurn[];

  readonly waitForTurn: (index: number) => Promise<StubHeadlessTurn>;

  // The next turn's process writes this end, then exits 0, before its start returns.
  readonly endNextTurnWith: (end: TurnEnd, totals?: TurnUsage) => void;

  // Each reader reports this end for a process that exits with no end of its own, as a reader that
  // saw a usage limit does.
  readonly endBareExitsWith: (end: TurnEnd) => void;

  // The next turn's process start throws this error.
  readonly throwOnNextTurn: (error: Error) => void;

  // Each turn's plan from now on carries these files.
  readonly planFiles: (files: TurnPlan['files']) => void;

  // A killed turn's process then runs on until its turn's exit, as a process that ignores the
  // kill's signal does.
  readonly holdKilledExits: () => void;
}

const READING_LINE = /^stub-reading (?<index>\d+)$/u;

export function buildStubHeadlessTurns(): StubHeadlessTurns {
  const turns: StubHeadlessTurn[] = [];
  const started: PromiseWithResolvers<StubHeadlessTurn>[] = [];
  const readings: TurnReading[] = [];
  const planned: TurnRequest[] = [];
  let nextEnd: { end: TurnEnd; totals?: TurnUsage } | null = null;
  let nextError: Error | null = null;
  let bareExitEnd: TurnEnd | null = null;
  let isKilledExitHeld = false;
  let nextFiles: TurnPlan['files'] = {};

  const getStarted = (index: number) => {
    started[index] ??= Promise.withResolvers<StubHeadlessTurn>();

    return started[index];
  };

  const startProcess = (spec: ProcessSpec): ProcessHandle => {
    const request = planned.shift();

    invariant(request !== undefined, 'a turn process started with no planned turn');

    if (nextError !== null) {
      const error = nextError;

      nextError = null;
      throw error;
    }

    const listeners: ((line: string) => void)[] = [];
    const held: string[] = [];

    const exited = Promise.withResolvers<{
      readonly exitCode: number | null;
      readonly lost?: true;
    }>();

    let killed = false;

    const writeLine = (line: string): void => {
      if (listeners.length === 0) {
        held.push(line);

        return;
      }

      for (const listener of listeners) {
        listener(line);
      }
    };

    const exit = (exitCode: number | null): void => {
      exited.resolve({ exitCode });
    };

    const turn: StubHeadlessTurn = {
      request,
      spec,
      isKilled: () => killed,
      writeReading: (reading) => {
        readings.push(reading);

        writeLine(`stub-reading ${readings.length - 1}`);
      },
      writeLine,
      exit,
      lose: () => {
        exited.resolve({ exitCode: null, lost: true });
      },
    };

    turns.push(turn);

    getStarted(turns.length - 1).resolve(turn);

    if (nextEnd !== null) {
      const queued = nextEnd;

      nextEnd = null;

      turn.writeReading({
        kind: 'end',
        end: queued.end,
        ...(queued.totals === undefined ? {} : { totals: queued.totals }),
      });

      exit(0);
    }

    return {
      onLine: (listener) => {
        listeners.push(listener);

        for (const line of held.splice(0)) {
          listener(line);
        }
      },
      kill: () => {
        killed = true;

        if (!isKilledExitHeld) {
          exit(null);
        }
      },
      exited: exited.promise,
    };
  };

  return {
    headless: {
      planTurn: (request) => {
        planned.push(request);

        return { bin: 'stub-harness', args: [], env: {}, stdin: request.prompt, files: nextFiles };
      },
      createTurnReader: () => ({
        readLine: (line) => {
          const index = READING_LINE.exec(line)?.groups?.['index'];
          const reading = index === undefined ? undefined : readings[Number(index)];

          return reading === undefined ? [] : [reading];
        },
        readExit: () => bareExitEnd,
      }),
    },
    startProcess,
    turns,
    waitForTurn: (index) => getStarted(index).promise,
    endNextTurnWith: (end, totals) => {
      nextEnd = { end, ...(totals === undefined ? {} : { totals }) };
    },
    endBareExitsWith: (end) => {
      bareExitEnd = end;
    },
    throwOnNextTurn: (error) => {
      nextError = error;
    },
    holdKilledExits: () => {
      isKilledExitHeld = true;
    },
    planFiles: (files) => {
      nextFiles = files;
    },
  };
}
