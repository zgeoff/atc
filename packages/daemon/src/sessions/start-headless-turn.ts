import { truncateDetail, truncateSummary } from '@atc/core';
import type { HeadlessRunHandle } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnRecord } from '@atc/store';
import type { SessionID, TurnEnd, TurnUsage } from '@atcx/contract';
import { match } from 'ts-pattern';
import { buildTurnEndEvent } from './build-turn-end-event';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';

interface StartHeadlessTurnOptions {
  readonly manager: SessionManager;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;
  readonly sessionID: SessionID;
  readonly number: number;
  readonly prompt: string;
  readonly recordTurnEvent: (
    sessionID: SessionID,
    ev: Readonly<AdapterEvent>,
    turn: TurnRecord,
  ) => void;
  readonly reporterSocket: string;

  // Runs after the turn's end is recorded, so the session's next queued turn can start.
  readonly onEnded: () => void;
}

const STOPPED_END: TurnEnd = {
  kind: 'failed',
  reason: 'stopped',
  detail: 'the turn was stopped',
  usage: null,
};

export function startHeadlessTurn(options: StartHeadlessTurnOptions): boolean {
  const session = options.manager.sessions.find((x) => x.id === options.sessionID);

  const runner =
    session === undefined
      ? null
      : (options.manager.findSessionAdapter(session)?.headlessRunner ?? null);

  const runtime = options.findRuntime(options.sessionID);

  if (
    session === undefined ||
    runner === null ||
    runtime === undefined ||
    runtime.headlessRun !== null
  ) {
    return false;
  }

  // The runner runs on the daemon's own host, so a session whose target
  // does not serve headless turns never reaches it.
  if (
    session.state === 'exited' ||
    options.manager.findExecutionRefusal(session, 'headless') !== null
  ) {
    return false;
  }

  options.manager.updateSurfaceState(options.sessionID, 'working', 'headless turn running');

  options.recordTurnEvent(
    options.sessionID,
    { kind: 'working', detail: truncateDetail(options.prompt) },
    { kind: 'started', number: options.number, prompt: options.prompt },
  );

  let handle: HeadlessRunHandle | null = null;
  let isClosed = false;
  let isQuiet = false;
  const startedAtMs = options.manager.clock.now();

  const endTurn = (end: TurnEnd, totals?: TurnUsage): void => {
    if (isClosed) {
      if (!isQuiet) {
        options.manager.log(
          `atc ignored a later end (${end.kind}) of the headless turn of session ${options.sessionID}`,
        );
      }

      return;
    }

    isClosed = true;

    if (runtime.headlessRun === run) {
      runtime.headlessRun = null;
    }

    // A wall clock set back during the turn times it as 0 ms, never as a negative duration.
    const durationMs = Math.max(0, options.manager.clock.now() - startedAtMs);

    recordTurnEnd(options, options.number, buildTimedTurnEnd(end, durationMs), totals);

    options.onEnded();
  };

  const run = {
    stop: () => {
      // The queued turns leave the queue first, so the running turn's end starts none of them.
      const queued = runtime.queuedTurns.splice(0);

      endTurn(STOPPED_END);

      for (const turn of queued) {
        recordTurnEnd(options, turn.number, STOPPED_END, undefined);
      }

      // The runner's own report of the stop comes after the daemon recorded it.
      isQuiet = true;
      handle?.stop();
    },

    abandon: () => {
      isClosed = true;
      isQuiet = true;

      if (runtime.headlessRun === run) {
        runtime.headlessRun = null;
      }

      handle?.stop();
    },
  };

  // The run is in place before the runner starts, so a runner that ends inside its own call
  // clears it.
  runtime.headlessRun = run;
  runtime.headlessStarted = true;

  const request = {
    cwd: session.cwd,
    prompt: options.prompt,
    ...(session.agentSessionID === undefined ? {} : { resume: session.agentSessionID }),
    sessionID: options.sessionID,
    reporterSocket: options.reporterSocket,
    ...(session.model === undefined ? {} : { model: session.model }),
    ...(session.effort === undefined ? {} : { effort: session.effort }),
    ...(session.pluginDirs === undefined ? {} : { pluginDirs: session.pluginDirs }),
    ...(session.tools === undefined ? {} : { tools: session.tools }),
    ...(session.outputSchema === undefined ? {} : { outputSchema: session.outputSchema }),
    ...(session.withheldEnv.length === 0 ? {} : { withheldEnv: session.withheldEnv }),
    ...(options.manager.records === null || options.manager.findProvider(session)?.remote !== false
      ? {}
      : { recordPath: options.manager.records.getLocalPath(options.sessionID) }),
    ...(session.agentSessionID === undefined || session.priorTotals === undefined
      ? {}
      : { priorTotals: session.priorTotals }),
  };

  // A runner that throws before it returns ends the turn, and leaves the unrestored mark, so a
  // later restore still tries the session again.
  try {
    handle = runner(request, {
      onOutput: (text) => {
        if (isClosed) {
          if (!isQuiet) {
            options.manager.log(
              `atc ignored output after the headless turn of session ${options.sessionID} ended`,
            );
          }

          return;
        }

        options.manager.onOutput(session, text);
      },
      onEnd: endTurn,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    endTurn({
      kind: 'failed',
      reason: 'agent_error',
      detail: `headless run failed: ${message}`,
      usage: null,
    });

    throw error;
  }

  options.manager.removeUnrestoredMark(options.sessionID);

  return true;
}

function recordTurnEnd(
  options: StartHeadlessTurnOptions,
  number: number,
  end: TurnEnd,
  totals: TurnUsage | undefined,
): void {
  const session = options.manager.sessions.find((x) => x.id === options.sessionID);

  if (session === undefined) {
    return;
  }

  if (totals !== undefined) {
    options.manager.updateTurn(options.sessionID, totals);
  }

  const event = buildTurnEndEvent(end);

  // The end's events and the ended turn reach the store together, ahead of the fleet write that
  // the state change below starts.
  options.recordTurnEvent(options.sessionID, event, {
    kind: 'ended',
    number,
    end,
    ...(totals === undefined ? {} : { priorTotals: totals }),
  });

  // A kill ends the session before its turn, and the turn's end leaves the session exited.
  if (session.state !== 'exited') {
    match(end)
      .with({ kind: 'result' }, (result) => {
        const summary = truncateSummary(result.result);
        const message = summary === '' ? 'headless turn done' : summary;

        options.manager.updateSurfaceState(options.sessionID, 'done', message, result.result);
      })
      .with({ kind: 'done' }, () => {
        options.manager.updateSurfaceState(options.sessionID, 'done', 'headless turn done');
      })
      .with({ kind: 'failed' }, () => {
        options.manager.updateSurfaceState(options.sessionID, 'error', event.message ?? '');
      })
      .exhaustive();
  }
}

function buildTimedTurnEnd(end: TurnEnd, durationMs: number): TurnEnd {
  return match(end)
    .with({ kind: 'done' }, (done) => done)
    .with({ kind: 'result' }, (result) => ({
      ...result,
      usage: buildTimedUsage(result.usage, durationMs),
    }))
    .with({ kind: 'failed' }, (failed) =>
      failed.usage === null
        ? failed
        : { ...failed, usage: buildTimedUsage(failed.usage, durationMs) },
    )
    .exhaustive();
}

function buildTimedUsage(usage: TurnUsage, durationMs: number): TurnUsage {
  return {
    ...usage,
    durationMs,
    models: Object.fromEntries(
      Object.entries(usage.models).map(([model, used]) => [model, { ...used, durationMs }]),
    ),
  };
}
