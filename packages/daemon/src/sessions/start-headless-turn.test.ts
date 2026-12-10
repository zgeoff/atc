import { expect, mock, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import type { AdapterEvent } from '@atc/protocol';
import { createStateStore } from '@atc/store';
import type { TurnRecord } from '@atc/store';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { toAgentSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessRunner } from '../test-utils/build-stub-headless-runner';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createPublishedRecords } from './create-published-records';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { startHeadlessTurn } from './start-headless-turn';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-start-headless-turn-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const queries: string[] = [];

  const store = await createStateStore(dbPath, (query) => {
    queries.push(query.sql);
  });

  registerTestCleanup(() => store.stop());

  const headless = buildStubHeadlessRunner();

  const runtimes = new Map<SessionID, SessionRuntime>();

  const output: string[] = [];

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [{ ...buildStubHarnessAdapter(), headlessRunner: headless.runner }],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty', runCommand: runLocalCommand }),
      }),
    ],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
      onOutput: (_session, data) => {
        output.push(data);
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const recorder = buildStubLog();

  manager.log = recorder.log;

  manager.records = createPublishedRecords({
    store,
    daemonID: store.daemonID,
    localDir: join(temporaryDirectory.path, 'records'),
    ghBin: 'gh',
    now: () => 0,
  });

  const recordTurnEvent =
    mock<(sessionID: SessionID, ev: Readonly<AdapterEvent>, turn: TurnRecord) => void>();

  const onEnded = mock<() => void>();

  return {
    directory: temporaryDirectory.path,
    manager,
    headless,
    recordTurnEvent,
    onEnded,
    runtimes,
    output,
    logged: recorder.lines,
    startTurn: (sessionID: SessionID, prompt: string) =>
      startHeadlessTurn({
        manager,
        findRuntime: (id) => runtimes.get(id),
        sessionID,
        number: 1,
        prompt,
        recordTurnEvent,
        reporterSocket: join(temporaryDirectory.path, 'reporter.sock'),
        onEnded,
      }),
    queries,
    readTurn: (sessionID: SessionID) => store.readTurn(sessionID, 1),

    // Starts a turn whose trail events and turn go to the real store.
    startStoredTurn: (sessionID: SessionID, prompt: string) =>
      startHeadlessTurn({
        manager,
        findRuntime: (id) => runtimes.get(id),
        sessionID,
        number: 1,
        prompt,
        recordTurnEvent: (turnSessionID, ev, turn) => {
          void store.recordTurnEvent(
            { atcId: turnSessionID, event: 'HeadlessTurn', payload: {} },
            ev,
            0,
            turn,
          );
        },
        reporterSocket: join(temporaryDirectory.path, 'reporter.sock'),
        onEnded,
      }),
  };
}

test('it starts a headless run that resumes the agent session of the session', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const started = ctx.startTurn(session.id, 'keep going');

  expect(started).toBeTrue();

  expect(ctx.headless.runs.map((run) => run.request)).toStrictEqual([
    {
      cwd: ctx.directory,
      prompt: 'keep going',
      resume: toAgentSessionID('a-1'),
      sessionID: session.id,
      reporterSocket: join(ctx.directory, 'reporter.sock'),
      recordPath: join(ctx.directory, 'records', `${session.id}.json`),
    },
  ]);
});

test('it starts a headless run with the plugin folders the spawn kept', async () => {
  const ctx = await setupTest();

  const pluginDir = join(ctx.directory, 'plugins', 'band');

  mkdirSync(pluginDir, { recursive: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    overrides: { pluginDirs: [pluginDir] },
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  expect(ctx.headless.runs.map((run) => run.request.pluginDirs)).toStrictEqual([[pluginDir]]);
});

test('it starts a headless run without the credential of the workspace of the session', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'local',
    materialize: async (host) => {
      await host.readyHost(1);

      return {
        workspace: {
          repoURL: 'https://example.test/harbor.git',
          sha: 'a1b2c3d',
          materializedAt: 0,
        },
        branch: 'main',
        withheldEnv: ['WORKSPACE_CRED', 'GIT_ASKPASS'],
      };
    },
    answer: () => {},
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  expect(ctx.headless.runs.map((run) => run.request.withheldEnv)).toStrictEqual([
    ['WORKSPACE_CRED', 'GIT_ASKPASS'],
  ]);
});

test('it marks the session as working and records the prompt in the event trail', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  expect(ctx.recordTurnEvent).toHaveBeenCalledExactlyOnceWith(
    session.id,
    { kind: 'working', detail: 'keep going' },
    { kind: 'started', number: 1, prompt: 'keep going' },
  );

  expect({ state: session.state, lastMsg: session.lastMsg }).toStrictEqual({
    state: 'working',
    lastMsg: 'headless turn running',
  });
});

test('it reports a finished turn as done with its whole final message as the result', async () => {
  const ctx = await setupTest();

  const result = `Fixed the auth bug.\n\n${'The token refresh now retries once. '.repeat(10)}`;

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  const end = { kind: 'result' as const, result, output: null, usage: buildMockTurnUsage() };

  run.events.onEnd(end);

  expect({
    state: session.state,
    result: session.result,
    turn: ctx.recordTurnEvent.mock.lastCall?.[2],
  }).toStrictEqual({
    state: 'done',
    result,
    turn: {
      kind: 'ended',
      number: 1,
      end: { ...end, usage: { ...end.usage, durationMs: expect.toBeNumber() } },
    },
  });
});

test('it shows the final message of a finished turn as the latest message and detail', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({
    kind: 'result',
    result: 'all green after the retry fix',
    output: null,
    usage: buildMockTurnUsage(),
  });

  expect({ lastMsg: session.lastMsg, lastDetail: session.lastDetail }).toStrictEqual({
    lastMsg: 'all green after the retry fix',
    lastDetail: 'all green after the retry fix',
  });
});

test('it records the finish of a turn in the event trail', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({
    kind: 'result',
    result: 'all green',
    output: null,
    usage: buildMockTurnUsage(),
  });

  expect(ctx.recordTurnEvent).toHaveBeenLastCalledWith(
    session.id,
    { kind: 'done', detail: 'all green' },
    {
      kind: 'ended',
      number: 1,
      end: { kind: 'result', result: 'all green', output: null, usage: expect.any(Object) },
    },
  );
});

test("it calls the turn's end hook once its end is recorded", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({ kind: 'done' });

  expect(ctx.onEnded).toHaveBeenCalledOnce();
});

test('it reports a failed turn as an error with its reason and detail', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({
    kind: 'failed',
    reason: 'agent_error',
    detail: 'error_max_turns',
    usage: buildMockTurnUsage(),
  });

  expect({ state: session.state, lastMsg: session.lastMsg }).toStrictEqual({
    state: 'error',
    lastMsg: 'headless turn agent_error: error_max_turns',
  });

  expect(ctx.recordTurnEvent).toHaveBeenLastCalledWith(
    session.id,
    {
      kind: 'error',
      message: 'headless turn agent_error: error_max_turns',
      detail: 'headless turn agent_error: error_max_turns',
    },
    {
      kind: 'ended',
      number: 1,
      end: {
        kind: 'failed',
        reason: 'agent_error',
        detail: 'error_max_turns',
        usage: expect.any(Object),
      },
    },
  );
});

test('it starts the next turn once a turn finishes', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({ kind: 'result', result: 'done', output: null, usage: buildMockTurnUsage() });

  const started = ctx.startTurn(session.id, 'second');

  expect(started).toBeTrue();
  expect(ctx.headless.runs.map((each) => each.request.prompt)).toStrictEqual(['first', 'second']);
});

test('it starts the next turn after a turn whose stream ended with no result', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({
    kind: 'failed',
    reason: 'no_result',
    detail: 'the stream ended with no result',
    usage: null,
  });

  const started = ctx.startTurn(session.id, 'second');

  expect(started).toBeTrue();
  expect(ctx.headless.runs.map((each) => each.request.prompt)).toStrictEqual(['first', 'second']);
});

test('it starts the next turn after a runner that ended its turn before it returned', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  ctx.headless.endNextRunWith({
    kind: 'failed',
    reason: 'agent_error',
    detail: 'the CLI exited at start-up',
    usage: null,
  });

  ctx.startTurn(session.id, 'first');

  const started = ctx.startTurn(session.id, 'second');

  expect(started).toBeTrue();
  expect(ctx.headless.runs.map((each) => each.request.prompt)).toStrictEqual(['first', 'second']);
});

test('it starts no second run while a turn still runs', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const second = ctx.startTurn(session.id, 'second');

  expect(second).toBeFalse();
  expect(ctx.headless.runs).toHaveLength(1);
});

test('it records one end for a turn whose runner reports a second end, and logs the second', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({
    kind: 'result',
    result: 'all green',
    output: null,
    usage: buildMockTurnUsage(),
  });

  run.events.onEnd({ kind: 'failed', reason: 'agent_error', detail: 'late throw', usage: null });

  const ends = ctx.recordTurnEvent.mock.calls.filter((call) => call[2].kind === 'ended');

  expect({ state: session.state, ends: ends.length }).toStrictEqual({ state: 'done', ends: 1 });

  expect(ctx.logged).toStrictEqual([
    `atc ignored a later end (failed) of the headless turn of session ${session.id}`,
  ]);
});

test("it writes a turn's end event to the store before any fleet write that the end starts", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startStoredTurn(session.id, 'keep going');

  await waitFor(async () => {
    const turn = await ctx.readTurn(session.id);

    expect(turn?.state).toBe('running');
  });

  const [run] = ctx.headless.runs;

  invariant(run);

  const before = ctx.queries.length;

  run.events.onEnd({
    kind: 'result',
    result: 'all green',
    output: null,
    usage: buildMockTurnUsage(),
  });

  await waitFor(() => {
    const fleetWrites = ctx.queries.slice(before).filter((sql) => sql.startsWith('update "fleet"'));

    expect(fleetWrites).not.toBeEmpty();
  });

  const writes = ctx.queries
    .slice(before)
    .filter((sql) => /^(?:insert|update|delete)/u.test(sql))
    .map((sql) => sql.split(' ', 3).join(' '));

  expect(writes.slice(0, 4)).toStrictEqual([
    'update "turns" set',
    'insert into "events"',
    'insert into "events"',
    'update "fleet" set',
  ]);
});

test('it writes no output that a runner reports after its turn ended, and logs it', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onEnd({ kind: 'failed', reason: 'stopped', detail: 'stopped', usage: null });
  run.events.onOutput('late\r\n');

  expect({ output: ctx.output, logged: ctx.logged }).toStrictEqual({
    output: [],
    logged: [`atc ignored output after the headless turn of session ${session.id} ended`],
  });
});

test('it ends a stopped turn as failed with stopped, and stops its runner', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.stopHeadlessRun();

  expect({
    turn: ctx.recordTurnEvent.mock.lastCall?.[2],
    state: session.state,
    stopped: ctx.headless.runs.map((run) => run.stopped),
  }).toStrictEqual({
    turn: {
      kind: 'ended',
      number: 1,
      end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
    },
    state: 'error',
    stopped: [true],
  });
});

test('it ends the queued turns of a stopped session as stopped', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.queuedTurns.push({ number: 2, prompt: 'then this', isStored: true });
  runtime.stopHeadlessRun();

  const ends = ctx.recordTurnEvent.mock.calls
    .map((call) => call[2])
    .filter((turn) => turn.kind === 'ended');

  const stopped = {
    kind: 'failed',
    reason: 'stopped',
    detail: 'the turn was stopped',
    usage: null,
  } as const;

  expect({ ends, queued: runtime.queuedTurns }).toStrictEqual({
    ends: [
      { kind: 'ended', number: 1, end: stopped },
      { kind: 'ended', number: 2, end: stopped },
    ],
    queued: [],
  });
});

test('it keeps a killed session exited when its turn ends after the kill', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  await ctx.manager.kill(session.id, true);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.stopHeadlessRun();

  expect({
    state: session.state,
    turn: ctx.recordTurnEvent.mock.lastCall?.[2].kind,
  }).toStrictEqual({ state: 'exited', turn: 'ended' });
});

test('it records no end for a turn whose run is abandoned', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.dispose();

  const ends = ctx.recordTurnEvent.mock.calls.filter((call) => call[2].kind === 'ended');

  expect({ ends, stopped: ctx.headless.runs.map((run) => run.stopped) }).toStrictEqual({
    ends: [],
    stopped: [true],
  });
});

test('it passes the totals the previous turn reported to a resumed turn', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [first] = ctx.headless.runs;

  invariant(first);

  const totals = buildMockTurnUsage({ inputTokens: 1000 });

  first.events.onEnd(
    { kind: 'result', result: 'step one done', output: null, usage: buildMockTurnUsage() },
    totals,
  );

  ctx.startTurn(session.id, 'second');

  expect(ctx.headless.runs.map((run) => run.request.priorTotals)).toStrictEqual([
    undefined,
    totals,
  ]);
});

test('it keeps the prior totals for a turn that reported none', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [first] = ctx.headless.runs;

  invariant(first);

  const totals = buildMockTurnUsage({ inputTokens: 1000 });

  first.events.onEnd(
    { kind: 'result', result: 'step one done', output: null, usage: buildMockTurnUsage() },
    totals,
  );

  ctx.startTurn(session.id, 'second');

  const [, second] = ctx.headless.runs;

  invariant(second);

  second.events.onEnd({
    kind: 'failed',
    reason: 'agent_error',
    detail: 'error_during_execution',
    usage: buildMockTurnUsage({ inputTokens: 0 }),
  });

  ctx.startTurn(session.id, 'third');

  expect(ctx.headless.runs.map((run) => run.request.priorTotals)).toStrictEqual([
    undefined,
    totals,
    totals,
  ]);
});

test("it reports a turn's duration as the daemon timed it, from the turn's start to its end", async () => {
  const ctx = await setupTest();

  const clock = buildStubClock(1_000_000);

  ctx.manager.clock = clock;

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  clock.advance(4000);

  run.events.onEnd({
    kind: 'result',
    result: 'all green',
    output: null,
    usage: buildMockTurnUsage({
      durationMs: 5,
      models: { 'model-a': buildMockTurnUsage({ durationMs: 5 }) },
    }),
  });

  expect(ctx.recordTurnEvent.mock.lastCall?.[2]).toStrictEqual({
    kind: 'ended',
    number: 1,
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: expect.objectContaining({
        durationMs: 4000,
        models: { 'model-a': expect.objectContaining({ durationMs: 4000 }) },
      }),
    },
  });
});

test('it times a turn as 0 ms when the wall clock is set back during it', async () => {
  const ctx = await setupTest();

  const clock = buildStubClock(1_000_000);
  let setBackMs = 0;

  ctx.manager.clock = { ...clock, now: () => clock.now() - setBackMs };

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  setBackMs = 5000;

  run.events.onEnd({
    kind: 'result',
    result: 'all green',
    output: null,
    usage: buildMockTurnUsage({ models: { 'model-a': buildMockTurnUsage() } }),
  });

  expect(ctx.recordTurnEvent.mock.lastCall?.[2]).toStrictEqual({
    kind: 'ended',
    number: 1,
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: expect.objectContaining({
        durationMs: 0,
        models: { 'model-a': expect.objectContaining({ durationMs: 0 }) },
      }),
    },
  });
});

test('it ends the turn of a runner that throws before it returns, and starts the next turn', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.headless.throwOnNextRun(new Error('the settings file is gone'));

  expect(() => ctx.startTurn(session.id, 'first')).toThrowWithMessage(
    Error,
    'the settings file is gone',
  );

  expect({ turn: ctx.recordTurnEvent.mock.lastCall?.[2], state: session.state }).toStrictEqual({
    turn: {
      kind: 'ended',
      number: 1,
      end: {
        kind: 'failed',
        reason: 'agent_error',
        detail: 'headless run failed: the settings file is gone',
        usage: null,
      },
    },
    state: 'error',
  });

  expect(ctx.startTurn(session.id, 'second')).toBeTrue();
});
