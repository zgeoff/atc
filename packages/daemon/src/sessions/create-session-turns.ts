import { PROMPT_PREVIEW_LENGTH, buildUnmarkedText } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import type { StateStore, TurnRecord } from '@atc/store';
import type { SessionID, TurnEnd } from '@atcx/contract';
import { ignoreRejection } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';

interface SessionTurnsDeps {
  readonly manager: Pick<SessionManager, 'sessions' | 'log' | 'background' | 'sleepHeadlessHost'>;
  readonly store: Pick<StateStore, 'addTurn'>;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;

  // Starts one headless turn, and calls onEnded once its end is recorded; false when the turn
  // cannot start.
  readonly startTurn: (
    sessionID: SessionID,
    number: number,
    prompt: string,
    onEnded: () => void,
  ) => boolean;

  readonly recordTurn: (
    sessionID: SessionID,
    ev: Readonly<AdapterEvent> | null,
    turn: TurnRecord,
  ) => void;
}

// A turn that holds its number and its queue place, and that no later turn runs ahead of, until it
// is stored.
export interface TurnReservation {
  readonly number: number;

  // Stores the turn and answers its number; when the write fails, it throws and frees the queue
  // place.
  readonly write: (effectRef: string | null) => Promise<number>;
}

export interface SessionTurns {
  // Numbers the turn and queues it at once, before any await.
  readonly reserveTurn: (sessionID: SessionID, prompt: string) => TurnReservation;

  // Numbers the turn and queues it, and answers its number once the store holds it. A headless
  // session runs its queue in order; a terminal's next prompt takes the oldest queued turn.
  readonly addTurn: (
    sessionID: SessionID,
    prompt: string,
    effectRef: string | null,
  ) => Promise<number>;

  // Queues a turn that no caller waits on, and logs a store write that fails.
  readonly queueTurn: (sessionID: SessionID, prompt: string) => void;

  // Starts the queued turns of a headless session, which an ejected terminal held back.
  readonly runQueuedTurns: (sessionID: SessionID) => void;

  // Ends a queued turn whose prompt never reached the terminal.
  readonly endQueuedTurn: (sessionID: SessionID, number: number, end: TurnEnd) => void;

  // Reads a terminal's hook event for an agent that reports its turns. A prompt starts a turn: the
  // oldest queued one with the same prompt, or a typed one with the next number. A done or an
  // error event ends it.
  readonly applyTerminalEvent: (sessionID: SessionID, ev: Readonly<AdapterEvent>) => void;

  // Ends the terminal's running turn, and every queued one of a terminal session, for a stop, a
  // kill, an eject or an exit. A headless session's own stop ends its queued turns.
  readonly endOpenTurns: (sessionID: SessionID, end: TurnEnd) => void;
}

const UNSTARTED_END: TurnEnd = {
  kind: 'failed',
  reason: 'process_lost',
  detail: 'the session could not start the turn',
  usage: null,
};

const MISSED_STOP_END: TurnEnd = { kind: 'done' };

export function createSessionTurns(deps: SessionTurnsDeps): SessionTurns {
  const manager = deps.manager;
  const store = deps.store;
  const findRuntime = deps.findRuntime;
  const startTurn = deps.startTurn;
  const recordTurn = deps.recordTurn;

  const endTurn = (sessionID: SessionID, number: number, end: TurnEnd): void => {
    recordTurn(sessionID, null, { kind: 'ended', number, end });
  };

  const runNextTurn = (sessionID: SessionID): void => {
    const runtime = findRuntime(sessionID);

    if (runtime === undefined) {
      return;
    }

    // A turn queued at a terminal sits ahead of an eject's handoff turn, and resumes the agent
    // session too, so no turn starts while the ejected terminal's process may still run.
    while (runtime.headlessRun === null && runtime.ejectedTerminalExit === null) {
      const [next] = runtime.queuedTurns;

      if (next === undefined || !next.isStored) {
        return;
      }

      runtime.queuedTurns.shift();

      const isStarted = startTurn(sessionID, next.number, next.prompt, () => {
        queueMicrotask(() => {
          tryRunNextTurn(sessionID);
        });
      });

      if (!isStarted) {
        manager.log(`atc could not start turn ${next.number} of session ${sessionID}`);

        endTurn(sessionID, next.number, UNSTARTED_END);

        const unstarted = manager.sessions.find((x) => x.id === sessionID);

        if (unstarted !== undefined) {
          ignoreRejection(
            manager.sleepHeadlessHost(unstarted),
            'sleepHeadlessHost logs a host that does not go to sleep',
          );
        }
      }
    }
  };

  const startTypedTurn = (sessionID: SessionID, prompt: string): void => {
    const session = manager.sessions.find((x) => x.id === sessionID);
    const runtime = findRuntime(sessionID);

    if (session === undefined || runtime === undefined) {
      return;
    }

    // A prompt while a turn runs means the agent never reported that turn's end.
    if (runtime.typedTurn !== null) {
      endTurn(sessionID, runtime.typedTurn, MISSED_STOP_END);
    }

    // A person can type a prompt before a submitted line reaches the agent, so only the queued
    // turn whose prompt the agent reports starts here. The agent's hook reports a long prompt's
    // first characters only.
    const reported = buildPromptKey(prompt);
    const isCut = prompt.length >= PROMPT_PREVIEW_LENGTH;

    const index = runtime.queuedTurns.findIndex((turn) => {
      const key = buildPromptKey(turn.prompt);

      return key === reported || (isCut && key.startsWith(reported));
    });

    const queued = index === -1 ? undefined : runtime.queuedTurns.splice(index, 1)[0];
    const number = queued?.number ?? (session.lastTurn ?? 0) + 1;

    session.lastTurn = Math.max(session.lastTurn ?? 0, number);
    runtime.typedTurn = number;

    recordTurn(sessionID, null, { kind: 'started', number, prompt: queued?.prompt ?? prompt });
  };

  const endTypedTurn = (sessionID: SessionID, end: TurnEnd): void => {
    const runtime = findRuntime(sessionID);
    const number = runtime?.typedTurn ?? null;

    if (runtime === undefined || number === null) {
      return;
    }

    runtime.typedTurn = null;

    endTurn(sessionID, number, end);
  };

  // A turn whose process fails to start has already ended as failed, and its end runs the next
  // turn.
  const tryRunNextTurn = (sessionID: SessionID): void => {
    try {
      runNextTurn(sessionID);
    } catch (error) {
      manager.log(
        `atc headless turn of session ${sessionID} failed to start: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const reserveTurn = (sessionID: SessionID, prompt: string): TurnReservation => {
    const session = manager.sessions.find((x) => x.id === sessionID);
    const runtime = findRuntime(sessionID);

    if (session === undefined || runtime === undefined) {
      throw new Error(`session ${sessionID} has no runtime for a turn`);
    }

    // The number and the queue place are taken before the store write, so two submits in flight
    // take two numbers in the order they arrived, and a terminal's prompt finds its turn queued.
    const number = (session.lastTurn ?? 0) + 1;
    const queued = { number, prompt, isStored: false };

    session.lastTurn = number;

    runtime.queuedTurns.push(queued);

    return {
      number,
      write: async (effectRef) => {
        try {
          await store.addTurn(sessionID, {
            number,
            prompt,
            ...(effectRef === null ? {} : { effectRef }),
          });
        } catch (error) {
          const index = runtime.queuedTurns.indexOf(queued);

          if (index !== -1) {
            runtime.queuedTurns.splice(index, 1);
          }

          // A turn that ended while this write ran left its host awake for the queued entry.
          ignoreRejection(
            manager.sleepHeadlessHost(session),
            'sleepHeadlessHost logs a host that does not go to sleep',
          );

          throw error;
        }

        queued.isStored = true;

        if (session.mode === 'headless') {
          tryRunNextTurn(sessionID);
        }

        return number;
      },
    };
  };

  // Async, so a session with no runtime rejects as a write failure does.
  const addTurn = async (
    sessionID: SessionID,
    prompt: string,
    effectRef: string | null,
  ): Promise<number> => {
    const number = await reserveTurn(sessionID, prompt).write(effectRef);

    return number;
  };

  return {
    reserveTurn,
    addTurn,

    queueTurn: (sessionID, prompt) => {
      manager.background.run(`turn event=unqueued session=${sessionID}`, () =>
        addTurn(sessionID, prompt, null),
      );
    },

    runQueuedTurns: (sessionID) => {
      if (manager.sessions.find((x) => x.id === sessionID)?.mode === 'headless') {
        tryRunNextTurn(sessionID);
      }
    },

    endQueuedTurn: (sessionID, number, end) => {
      const runtime = findRuntime(sessionID);
      const index = runtime?.queuedTurns.findIndex((turn) => turn.number === number) ?? -1;

      if (index !== -1) {
        runtime?.queuedTurns.splice(index, 1);
      }

      endTurn(sessionID, number, end);
    },

    applyTerminalEvent: (sessionID, ev) => {
      match(ev.kind)
        .with('working', () => {
          startTypedTurn(sessionID, ev.message ?? '');
        })
        .with('done', () => {
          endTypedTurn(sessionID, { kind: 'done' });
        })
        .with('error', () => {
          endTypedTurn(sessionID, {
            kind: 'failed',
            reason: 'agent_error',
            detail: ev.message ?? 'the agent reported an error',
            usage: null,
          });
        })
        .otherwise(() => {});
    },

    endOpenTurns: (sessionID, end) => {
      const session = manager.sessions.find((x) => x.id === sessionID);
      const runtime = findRuntime(sessionID);

      if (session === undefined || runtime === undefined) {
        return;
      }

      const typed = runtime.typedTurn;
      const queued = session.mode === 'pty' ? runtime.queuedTurns.splice(0) : [];

      runtime.typedTurn = null;

      if (typed !== null) {
        endTurn(sessionID, typed, end);
      }

      for (const turn of queued) {
        endTurn(sessionID, turn.number, end);
      }
    },
  };
}

// A line typed into a terminal reaches the agent's prompt hook without its paste markers, with
// its line breaks as \n, and with no edge whitespace.
function buildPromptKey(prompt: string): string {
  return buildUnmarkedText(prompt).replaceAll(/\r\n?/gu, '\n').trim();
}
