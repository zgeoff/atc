import { join } from 'node:path';
import { buildTarArchive, truncateDetail, truncateSummary } from '@atc/core';
import type {
  ProcessHandle,
  TurnPlan,
  TurnReader,
  TurnReading,
  TurnRequest,
} from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnRecord } from '@atc/store';
import type { SessionID, TurnEnd, TurnFailure, TurnUsage } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection } from '@zgeoff/std';
import { match } from 'ts-pattern';
import { buildHarnessEnv } from './build-harness-env';
import { buildTurnEndEvent } from './build-turn-end-event';
import { STOPPED_END } from './constants';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import type { TurnHost } from './setup-turn-host';
import type { LaterTurns } from './types';
import type { HeadlessLifecycleChanges } from './update-headless-lifecycle';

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

  // The daemon's state folder, which holds a local session's own folder.
  readonly stateDir: string;

  // Runs after the turn's end is recorded, so the session's next queued turn can start.
  readonly onEnded: () => void;
}

const RESET_TOTALS: TurnUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  turns: 0,
  durationMs: 0,
  models: {},
};

export function startHeadlessTurn(options: StartHeadlessTurnOptions): boolean {
  const session = options.manager.sessions.find((x) => x.id === options.sessionID);

  const headless =
    session === undefined ? null : (options.manager.findSessionAdapter(session)?.headless ?? null);

  const provider = session === undefined ? null : options.manager.findProvider(session);
  const startProcess = provider?.startProcess;
  const runtime = options.findRuntime(options.sessionID);

  if (
    session === undefined ||
    headless === null ||
    provider === null ||
    startProcess === undefined ||
    runtime === undefined ||
    runtime.headlessRun !== null
  ) {
    return false;
  }

  if (
    session.state === 'exited' ||
    options.manager.findExecutionRefusal(session, 'headless') !== null
  ) {
    return false;
  }

  options.manager.updateHeadlessLifecycle(options.sessionID, {
    turnRunning: true,
    endConfirmed: true,
    surface: { state: 'working', message: 'headless turn running' },
  });

  options.recordTurnEvent(
    options.sessionID,
    { kind: 'working', detail: truncateDetail(options.prompt) },
    { kind: 'started', number: options.number, prompt: options.prompt },
  );

  const resumed = session.agentSessionID;
  const origin = resumed === undefined ? 'new' : 'existing';
  let turnProcess: ProcessHandle | null = null;
  let isClosed = false;
  let isQuiet = false;
  let isReset = false;
  let laterTurnsAfterStop: LaterTurns | null = null;
  const finished = Promise.withResolvers<void>();

  // The reader's latest end, which the turn records once its process exits, so the turn's duration
  // runs to the exit. A process can write a second end, such as when a background task wakes the
  // agent after its first result.
  let readEnd: TurnEnd | null = null;
  let readTotals: TurnUsage | undefined;
  const startedAtMs = options.manager.clock.now();

  // A turn ended once its process exited publishes the exit with its end, in one event. A stopped
  // turn ends while its process still runs, and the run's finish publishes the exit.
  const endTurn = (
    end: TurnEnd,
    totals: TurnUsage | undefined,
    exit: HeadlessLifecycleChanges = {},
  ): void => {
    if (isClosed) {
      return;
    }

    isClosed = true;

    // A wall clock set back during the turn times it as 0 ms, never as a negative duration.
    const durationMs = Math.max(0, options.manager.clock.now() - startedAtMs);
    const keptTotals = totals ?? (isReset ? RESET_TOTALS : undefined);

    recordTurnEnd(options, {
      number: options.number,
      end: buildTimedTurnEnd(end, durationMs),
      totals: keptTotals,
      exit,
    });
  };

  // The next queued turn resumes the agent session, so it waits for this turn's process to exit.
  const finishRun = (exit: HeadlessLifecycleChanges = {}): void => {
    if (runtime.headlessRun === run) {
      runtime.headlessRun = null;

      options.manager.updateHeadlessLifecycle(options.sessionID, { ...exit, turnRunning: false });
    }

    // A turn submitted while the stopped process still ran ends stopped too when a terminal follows
    // the stop, so no turn starts beside the terminal that an adopt starts.
    if (laterTurnsAfterStop === 'end') {
      endQueuedTurns();
    }

    options.onEnded();

    // The sleep waits a microtask, so the session's next queued turn starts first and keeps the
    // host awake.
    queueMicrotask(() => {
      ignoreRejection(
        options.manager.sleepHeadlessHost(session),
        'sleepHeadlessHost logs a host that does not go to sleep',
      );
    });

    finished.resolve();
  };

  const endQueuedTurns = (): void => {
    for (const turn of runtime.queuedTurns.splice(0)) {
      recordTurnEnd(options, { number: turn.number, end: STOPPED_END, totals: undefined });
    }
  };

  const run = {
    stop: (laterTurns: LaterTurns) => {
      // A kill stops the run twice, and the second stop would end a turn submitted since the first.
      if (laterTurnsAfterStop !== null) {
        return finished.promise;
      }

      // The queued turns leave the queue first, so the running turn's end starts none of them.
      const queued = runtime.queuedTurns.splice(0);

      endTurn(readEnd ?? STOPPED_END, readTotals);

      for (const turn of queued) {
        recordTurnEnd(options, { number: turn.number, end: STOPPED_END, totals: undefined });
      }

      isQuiet = true;
      laterTurnsAfterStop = laterTurns;
      turnProcess?.kill();

      return finished.promise;
    },

    abandon: () => {
      isClosed = true;
      isQuiet = true;

      if (runtime.headlessRun === run) {
        runtime.headlessRun = null;

        options.manager.updateHeadlessLifecycle(options.sessionID, { turnRunning: false });
      }

      turnProcess?.kill();
    },
  };

  const readReading = (reading: TurnReading): void => {
    if (isClosed) {
      if (!isQuiet) {
        options.manager.log(
          `atc ignored a reading (${reading.kind}) after the headless turn of session ${options.sessionID} ended`,
        );
      }

      return;
    }

    match(reading)
      .with({ kind: 'started' }, (started) => {
        // Totals that another agent session reported say nothing of this one's conversation.
        if (
          session.agentSessionID !== undefined &&
          session.agentSessionID !== started.agentSessionID
        ) {
          isReset = true;
          readTotals = undefined;
        }

        options.manager.updateAgentSession(options.sessionID, started.agentSessionID, origin);
      })
      .with({ kind: 'output' }, (output) => {
        options.manager.onOutput(session, output.text);
      })
      .with({ kind: 'reset' }, () => {
        isReset = true;
        readTotals = undefined;
      })
      .with({ kind: 'end' }, (ended) => {
        readEnd = ended.end;
        readTotals = ended.totals ?? readTotals;
      })
      .exhaustive();
  };

  runtime.headlessRun = run;
  runtime.headlessStarted = true;

  const fields: Omit<TurnRequest, 'directory'> = {
    cwd: session.cwd,
    prompt: options.prompt,
    ...(resumed === undefined ? {} : { resume: resumed }),
    ...(session.model === undefined ? {} : { model: session.model }),
    ...(session.effort === undefined ? {} : { effort: session.effort }),
    ...(session.pluginDirs === undefined ? {} : { pluginDirs: session.pluginDirs }),
    ...(session.tools === undefined ? {} : { tools: session.tools }),
    ...(session.skills === undefined ? {} : { skills: session.skills }),
    ...(session.permissionMode === undefined ? {} : { permissionMode: session.permissionMode }),
    ...(session.outputSchema === undefined ? {} : { outputSchema: session.outputSchema }),
    ...(session.atcAccess === undefined ? {} : { atcMCP: true }),
    ...(session.agentHome === undefined ? {} : { agentHome: session.agentHome }),
    ...(session.agentSessionID === undefined || session.priorTotals === undefined
      ? {}
      : { priorTotals: session.priorTotals }),
  };

  const recordPath =
    options.manager.records === null || provider.remote
      ? null
      : options.manager.records.getLocalPath(options.sessionID);

  // The readied remote host the turn runs on; null for a local turn.
  let turnHost: TurnHost | null = null;

  // A turn whose process cannot start ends at once, and leaves the unrestored mark, so a later
  // restore still tries the session again.
  const failStart = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);

    endTurn(
      {
        kind: 'failed',
        reason: pickStartFailure(error),
        detail: `headless turn failed to start: ${message}`,
        usage: null,
      },
      undefined,
      { turnRunning: false },
    );

    finishRun();
  };

  const startPlannedProcess = (plan: TurnPlan, reader: TurnReader): void => {
    turnProcess = startProcess({
      host: session.hostKey,
      bin: plan.bin,
      args: plan.args,
      cwd: session.cwd,
      env: buildHarnessEnv(
        { ...turnHost?.env, ...plan.env },
        {
          sessionID: options.sessionID,
          socket: options.reporterSocket,
          ...(recordPath === null ? {} : { sessionRecord: recordPath }),
        },
        {
          daemonEnv: provider.remote ? {} : process.env,
          withheldEnv: session.withheldEnv,
        },
      ),
      withheldEnv: session.withheldEnv,
      stdin: plan.stdin,
      ...turnHost?.broker,
      ...(turnHost === null ? {} : { relay: turnHost.bindRelay() }),
    });

    options.manager.removeUnrestoredMark(options.sessionID);

    turnProcess.onLine((line) => {
      for (const reading of reader.readLine(line)) {
        readReading(reading);
      }
    });

    const startedProcess = turnProcess;

    const followExit = async () => {
      const exit = await startedProcess.exited;

      const exited = { turnRunning: false, endConfirmed: exit.lost !== true };

      endTurn(readEnd ?? reader.readExit() ?? pickExitEnd(exit.exitCode), readTotals, exited);
      finishRun(exited);
    };

    ignoreRejection(followExit(), 'the exit resolves for a lost process too, and ends the turn');
  };

  const logStartFailure = (error: unknown): void => {
    failStart(error);

    options.manager.log(
      `atc headless turn of session ${options.sessionID} failed to start: ${error instanceof Error ? error.message : String(error)}`,
    );
  };

  // The plan's files reach the session's folder before the turn's process starts. A stop during
  // the write ends the turn, so no process starts after it.
  const writeFilesAndStart = async (
    directory: string,
    plan: TurnPlan,
    reader: TurnReader,
  ): Promise<void> => {
    try {
      const files = collectArchiveFiles(plan.files);

      if (files.length > 0) {
        await provider.transferArchive(buildTarArchive(files), directory, session.hostKey);
      }

      if (isClosed) {
        finishRun();

        return;
      }

      startPlannedProcess(plan, reader);
    } catch (error) {
      logStartFailure(error);
    }
  };

  const planTurn = (directory: string): { plan: TurnPlan; reader: TurnReader } => {
    const request: TurnRequest = {
      ...fields,
      directory,
      ...(turnHost === null ? {} : { guest: turnHost.guest }),
    };

    return { plan: headless.planTurn(request), reader: headless.createTurnReader(request) };
  };

  const launchRemoteTurn = async (): Promise<void> => {
    let directory: string;
    let planned: { plan: TurnPlan; reader: TurnReader };

    try {
      turnHost = await options.manager.setupTurnHost(session);

      if (options.manager.hasHostLifecycle(session.target)) {
        options.manager.updateHeadlessLifecycle(options.sessionID, {
          vm: 'awake',
          wakesHost: true,
        });
      }

      directory = turnHost.guest.directory;
      planned = planTurn(directory);
    } catch (error) {
      logStartFailure(error);

      return;
    }

    await writeFilesAndStart(directory, planned.plan, planned.reader);
  };

  if (provider.remote) {
    ignoreRejection(launchRemoteTurn(), 'a turn that cannot start is logged and ends as failed');
  } else {
    const directory = join(options.stateDir, 'sessions', options.sessionID);

    // A local turn with no files starts its process before this call returns, and a start that
    // throws reaches the caller.
    try {
      const planned = planTurn(directory);

      if (Object.keys(planned.plan.files).length === 0) {
        startPlannedProcess(planned.plan, planned.reader);
      } else {
        ignoreRejection(
          writeFilesAndStart(directory, planned.plan, planned.reader),
          'a turn that cannot start is logged and ends as failed',
        );
      }
    } catch (error) {
      failStart(error);
      throw error;
    }
  }

  return true;
}

interface EndedTurn {
  readonly number: number;
  readonly end: TurnEnd;
  readonly totals: TurnUsage | undefined;

  // The exit of the turn's process, published with the end when the process has exited.
  readonly exit?: HeadlessLifecycleChanges;
}

function recordTurnEnd(options: StartHeadlessTurnOptions, ended: EndedTurn): void {
  const session = options.manager.sessions.find((x) => x.id === options.sessionID);

  if (session === undefined) {
    return;
  }

  if (ended.totals !== undefined) {
    options.manager.updateTurn(options.sessionID, ended.totals);
  }

  const event = buildTurnEndEvent(ended.end);

  // The end's events and the ended turn reach the store together, ahead of the fleet write that
  // the state change below starts.
  options.recordTurnEvent(options.sessionID, event, {
    kind: 'ended',
    number: ended.number,
    end: ended.end,
    ...(ended.totals === undefined ? {} : { priorTotals: ended.totals }),
  });

  // A kill ends the session before its turn, and the turn's end leaves the session exited.
  if (session.state === 'exited') {
    options.manager.updateHeadlessLifecycle(options.sessionID, ended.exit ?? {});

    return;
  }

  const surface = match(ended.end)
    .with({ kind: 'result' }, (result) => {
      const summary = truncateSummary(result.result);

      return {
        state: 'done' as const,
        message: summary === '' ? 'headless turn done' : summary,
        result: result.result,
      };
    })
    .with({ kind: 'done' }, () => ({ state: 'done' as const, message: 'headless turn done' }))
    .with({ kind: 'failed' }, () => ({ state: 'error' as const, message: event.message ?? '' }))
    .exhaustive();

  options.manager.updateHeadlessLifecycle(options.sessionID, { ...ended.exit, surface });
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

function pickStartFailure(error: unknown): TurnFailure {
  return error instanceof AtcError &&
    (error.code === 'host_unavailable' || error.code === 'broker_not_ready')
    ? 'host_unavailable'
    : 'agent_error';
}

// A turn whose process exits with no end of its own: a clean exit wrote no result, and any other
// exit lost the process.
function pickExitEnd(exitCode: number | null): TurnEnd {
  return exitCode === 0
    ? {
        kind: 'failed',
        reason: 'no_result',
        detail: 'the stream ended with no result',
        usage: null,
      }
    : {
        kind: 'failed',
        reason: 'process_lost',
        detail: `the turn's process exited ${exitCode === null ? 'on a signal' : String(exitCode)} with no result`,
        usage: null,
      };
}

function collectArchiveFiles(
  files: TurnPlan['files'],
): { path: string; content: string | Uint8Array; mode?: number }[] {
  return Object.entries(files).map(([path, file]) =>
    typeof file === 'string' || file instanceof Uint8Array
      ? { path, content: file }
      : { path, content: file.content, mode: file.mode },
  );
}
