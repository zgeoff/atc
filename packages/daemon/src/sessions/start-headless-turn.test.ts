import { expect, mock, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { HarnessRelay, LaunchTicket } from '@atc/plugin-api';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnRecord } from '@atc/store';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { ignoreRejection, pick } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createRuntimeAuthBinder } from '../auth/create-runtime-auth-binder';
import type { BridgeBinding } from '../auth/is-binding-current';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubBrokeredGatewayAdapter } from '../test-utils/build-stub-brokered-gateway-adapter';
import { buildStubCredentialBroker } from '../test-utils/build-stub-credential-broker';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubLocalProvider } from '../test-utils/build-stub-local-provider';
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

  const store = await openTestStateStore(dbPath, (query) => {
    queries.push(query.sql);
  });

  registerTestCleanup(() => store.stop());

  const headless = buildStubHeadlessTurns();

  const runtimes = new Map<SessionID, SessionRuntime>();

  const output: string[] = [];
  const stateEvents: { state: string; turnRunning: boolean }[] = [];
  const relays: { binding: BridgeBinding; relay: HarnessRelay }[] = [];

  // A held write keeps every file write from landing until the test releases it.
  let fileWriteGate = Promise.resolve();
  const fileWriter = buildStubLocalProvider();

  const writeFiles = async (archive: Uint8Array, directory: string): Promise<void> => {
    await fileWriteGate;

    await fileWriter.transferArchive(archive, directory);
  };

  const localProvider = buildStubLocalProvider({
    startProcess: headless.startProcess,
    transferArchive: writeFiles,
  });

  const remoteProvider = buildStubMemoryProvider({
    kind: 'remote',
    remote: true,
    guest: { directory: join(temporaryDirectory.path, 'guest'), atc: null },
    runCommand: runLocalCommand,
    startProcess: headless.startProcess,
    transferArchive: writeFiles,
  });

  const broker = buildStubCredentialBroker();

  const brokeredProvider = buildStubMemoryProvider({
    kind: 'brokered',
    remote: true,
    credentials: { kind: 'broker', broker, rebindChangedAuth: false },
    guest: { directory: join(temporaryDirectory.path, 'vault-guest'), atc: '/opt/atc/bin/atc' },
    runCommand: runLocalCommand,
    startProcess: headless.startProcess,
    transferArchive: writeFiles,
  });

  const sleepFailure: { error: Error | null } = { error: null };

  const sleepingProvider = buildStubMemoryProvider({
    kind: 'sleeper',
    remote: true,
    capabilities: { suspend: true },
    suspendHost: () =>
      sleepFailure.error === null ? Promise.resolve() : Promise.reject(sleepFailure.error),
    guest: { directory: join(temporaryDirectory.path, 'sleeper-guest'), atc: null },
    runCommand: runLocalCommand,
    startProcess: headless.startProcess,
    transferArchive: writeFiles,
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    hasActiveTurn: (id) => {
      const runtime = runtimes.get(id);

      return (
        runtime !== undefined && (runtime.headlessRun !== null || runtime.queuedTurns.length > 0)
      );
    },
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [
      { ...buildStubHarnessAdapter(), headless: headless.headless, takesAtcMCP: true },
      {
        ...buildStubHarnessAdapter({ id: 'sower' }),
        headless: headless.headless,
        planGuestSpawn: () => ({
          bin: 'stub-harness',
          args: [],
          files: { 'settings.json': '{}' },
        }),
      },
      { ...buildStubBrokeredGatewayAdapter(), headless: headless.headless },
    ],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: localProvider,
      }),
      buildMockExecutionTarget({
        id: 'box',
        identity: 'remote:test',
        provider: remoteProvider,
      }),
      buildMockExecutionTarget({
        id: 'vault',
        identity: 'brokered:test',
        provider: brokeredProvider,
      }),
      buildMockExecutionTarget({
        id: 'sleeper',
        identity: 'sleeper:test',
        provider: sleepingProvider,
      }),
    ],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }

        if (kind === 'state') {
          stateEvents.push({ state: session.state, turnRunning: session.turnRunning });
        }
      },
      onOutput: (_session, data) => {
        output.push(data);
      },
      onRelay: (binding, relay) => {
        relays.push({ binding, relay });
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const authBinder = createRuntimeAuthBinder(store, []);

  manager.authBinder = authBinder;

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
    authBinder,
    broker,
    headless,
    recordTurnEvent,
    onEnded,
    runtimes,
    output,
    stateEvents,
    relays,
    logged: recorder.lines,
    fileWrites: localProvider.transfers,
    remoteFileWrites: remoteProvider.transfers,
    sleeps: sleepingProvider.suspended,
    remoteSleeps: remoteProvider.suspended,
    failSleeps: (error: Error) => {
      sleepFailure.error = error;
    },
    holdFileWrites: () => {
      const held = Promise.withResolvers<void>();

      fileWriteGate = held.promise;

      return held;
    },
    startTurn: (sessionID: SessionID, prompt: string) =>
      startHeadlessTurn({
        manager,
        findRuntime: (id) => runtimes.get(id),
        sessionID,
        number: 1,
        prompt,
        recordTurnEvent,
        reporterSocket: join(temporaryDirectory.path, 'reporter.sock'),
        stateDir: temporaryDirectory.path,
        onEnded,
      }),
    queries,
    readTurn: (sessionID: SessionID) => store.readTurn(sessionID, 1),
    readLifecycle: (sessionID: SessionID) => {
      const descriptor = manager.collectDescriptors().find((x) => x.id === sessionID);

      return descriptor === undefined
        ? null
        : {
            state: descriptor.state,
            alive: descriptor.alive,
            harness: descriptor.lifecycle.harness,
            vm: descriptor.lifecycle.vm,
          };
    },

    // Starts a turn whose trail events and turn go to the real store.
    startStoredTurn: (sessionID: SessionID, prompt: string) =>
      startHeadlessTurn({
        manager,
        findRuntime: (id) => runtimes.get(id),
        sessionID,
        number: 1,
        prompt,
        recordTurnEvent: (turnSessionID, ev, turn) => {
          ignoreRejection(
            store.recordTurnEvent(
              { atcId: turnSessionID, event: 'HeadlessTurn', payload: {} },
              ev,
              0,
              turn,
            ),
            'the test reads the stored turn, so a write that fails shows there',
          );
        },
        reporterSocket: join(temporaryDirectory.path, 'reporter.sock'),
        stateDir: temporaryDirectory.path,
        onEnded,
      }),
  };
}

test("it plans a turn that resumes the session's agent session, and starts its process in the session's folder with the session's env", async () => {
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

  expect(
    ctx.headless.turns.map((turn) => ({
      request: turn.request,
      spec: {
        ...turn.spec,
        env: pick(turn.spec.env, ['ATC_SESSION_ID', 'ATC_SOCKET', 'ATC_SESSION_RECORD']),
      },
    })),
  ).toStrictEqual([
    {
      request: {
        cwd: ctx.directory,
        directory: join(ctx.directory, 'sessions', session.id),
        prompt: 'keep going',
        resume: toAgentSessionID('a-1'),
      },
      spec: {
        host: session.hostKey,
        bin: 'stub-harness',
        args: [],
        cwd: ctx.directory,
        env: {
          ATC_SESSION_ID: session.id,
          ATC_SOCKET: join(ctx.directory, 'reporter.sock'),
          ATC_SESSION_RECORD: join(ctx.directory, 'records', `${session.id}.json`),
        },
        withheldEnv: [],
        stdin: 'keep going',
      },
    },
  ]);
});

test('it plans a turn with the agent home the session read at its spawn', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  session.agentHome = '/home/guest/.grok';

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  expect(ctx.headless.turns.map((turn) => turn.request)).toStrictEqual([
    {
      cwd: ctx.directory,
      prompt: 'keep going',
      resume: toAgentSessionID('a-1'),
      directory: join(ctx.directory, 'sessions', session.id),
      agentHome: '/home/guest/.grok',
    },
  ]);
});

test('it plans a turn with the plugin folders the spawn kept', async () => {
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

  expect(ctx.headless.turns.map((turn) => turn.request.pluginDirs)).toStrictEqual([[pluginDir]]);
});

test("it starts a turn's process without the credential of the workspace of the session", async () => {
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

  expect(ctx.headless.turns.map((turn) => turn.spec.withheldEnv)).toStrictEqual([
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  const end = { kind: 'result' as const, result, output: null, usage: buildMockTurnUsage() };

  turn.writeReading({ kind: 'end', end });
  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'all green after the retry fix',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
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

test("it calls the turn's end hook once its process exits, after its end is recorded", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({ kind: 'end', end: { kind: 'done' } });

  const calledBeforeExit = ctx.onEnded.mock.calls.length;

  turn.exit(0);

  await waitFor(() => {
    expect([calledBeforeExit, ctx.onEnded.mock.calls.length]).toStrictEqual([0, 1]);
  });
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'error_max_turns',
      usage: buildMockTurnUsage(),
    },
  });

  turn.exit(1);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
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

test("it starts the next turn once a turn's process exits", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'done', output: null, usage: buildMockTurnUsage() },
  });

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  const started = ctx.startTurn(session.id, 'second');

  expect(started).toBeTrue();
  expect(ctx.headless.turns.map((each) => each.request.prompt)).toStrictEqual(['first', 'second']);
});

test('it reports a headless session as a live, running harness while its turn runs', async () => {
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

  expect(ctx.readLifecycle(session.id)).toStrictEqual({
    state: 'working',
    alive: true,
    harness: 'running',
    vm: 'none',
  });
});

test("it reports a headless session as an exited harness that isn't alive once its turn's process exits", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'done', output: null, usage: buildMockTurnUsage() },
  });

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  expect(ctx.readLifecycle(session.id)).toStrictEqual({
    state: 'done',
    alive: false,
    harness: 'exited',
    vm: 'none',
  });
});

test('it reports the host of a turn on a target whose hosts sleep as awake once the turn readies it', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.manager.updateHeadlessLifecycle(session.id, { vm: 'asleep' });
  ctx.startTurn(session.id, 'keep going');

  await ctx.headless.waitForTurn(0);

  expect(ctx.readLifecycle(session.id)).toStrictEqual({
    state: 'working',
    alive: true,
    harness: 'running',
    vm: 'awake',
  });
});

test("it starts no next turn while an ended turn's process still runs", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'done', output: null, usage: buildMockTurnUsage() },
  });

  expect(ctx.startTurn(session.id, 'second')).toBeFalse();
});

test.each([
  {
    exitCode: 0,
    end: {
      kind: 'failed',
      reason: 'no_result',
      detail: 'the stream ended with no result',
      usage: null,
    },
  },
  {
    exitCode: 1,
    end: {
      kind: 'failed',
      reason: 'process_lost',
      detail: "the turn's process exited 1 with no result",
      usage: null,
    },
  },
  {
    exitCode: null,
    end: {
      kind: 'failed',
      reason: 'process_lost',
      detail: "the turn's process exited on a signal with no result",
      usage: null,
    },
  },
] as const)(
  'it ends a turn whose process exits $exitCode with no end as $end.reason',
  async (row) => {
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

    const [turn] = ctx.headless.turns;

    invariant(turn);

    turn.exit(row.exitCode);

    await waitFor(() => {
      expect(ctx.onEnded).toHaveBeenCalledOnce();
    });

    expect(ctx.recordTurnEvent.mock.lastCall?.[2]).toStrictEqual({
      kind: 'ended',
      number: 1,
      end: row.end,
    });
  },
);

test('it ends a turn whose process exits with no end with the end its reader reports for the exit', async () => {
  const ctx = await setupTest();

  ctx.headless.endBareExitsWith({
    kind: 'failed',
    reason: 'usage_limit',
    detail: 'the stream ended with no result after a rejected rate limit event',
    usage: null,
  });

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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  expect(ctx.recordTurnEvent.mock.lastCall?.[2]).toStrictEqual({
    kind: 'ended',
    number: 1,
    end: {
      kind: 'failed',
      reason: 'usage_limit',
      detail: 'the stream ended with no result after a rejected rate limit event',
      usage: null,
    },
  });
});

test('it starts the next turn after a turn whose process ended it and exited before its start returned', async () => {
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

  ctx.headless.endNextTurnWith({
    kind: 'failed',
    reason: 'agent_error',
    detail: 'the CLI exited at start-up',
    usage: null,
  });

  ctx.startTurn(session.id, 'first');

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  const started = ctx.startTurn(session.id, 'second');

  expect(started).toBeTrue();
  expect(ctx.headless.turns.map((each) => each.request.prompt)).toStrictEqual(['first', 'second']);
});

test('it keeps the agent session a turn reports starting under, for the next turn to resume', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({ kind: 'started', agentSessionID: toAgentSessionID('a-7') });

  expect(session.agentSessionID).toBe(toAgentSessionID('a-7'));
});

test('it reads the logs of the agent session a fresh session reports starting under', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({ kind: 'started', agentSessionID: toAgentSessionID('a-7') });

  await waitFor(() => {
    expect(session.logAgentSessionID).toBe(toAgentSessionID('a-7'));
  });
});

test('it reads no logs for an agent session that a turn reports starting under while another session holds it', async () => {
  const ctx = await setupTest();

  const spawn = { cwd: ctx.directory, prompt: '', cols: 80, rows: 24 };

  const holder = await ctx.manager.spawn({ ...spawn, name: 'holder' });
  const session = await ctx.manager.spawn({ ...spawn, name: 'worker' });

  ctx.manager.yankHeadless(holder.id);
  ctx.startTurn(holder.id, 'first');

  const [holderTurn] = ctx.headless.turns;

  invariant(holderTurn);

  holderTurn.writeReading({ kind: 'started', agentSessionID: toAgentSessionID('a-7') });

  await waitFor(() => {
    expect(holder.logAgentSessionID).toBe(toAgentSessionID('a-7'));
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [, turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({ kind: 'started', agentSessionID: toAgentSessionID('a-7') });

  await waitFor(() => {
    expect(ctx.logged).toContain(
      `session ${session.id} first reported agent session a-7, which another session holds; atc reads no log for it`,
    );
  });

  expect(session.logAgentSessionID).toBeUndefined();
});

test("it shows each output reading on the session's screen", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({ kind: 'output', text: 'reading the parser\r\n' });

  expect(ctx.output).toStrictEqual(['reading the parser\r\n']);
});

test('it starts no second turn while a turn still runs', async () => {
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
  expect(ctx.headless.turns).toHaveLength(1);
});

test('it ends a turn whose process reports a second end with the second end once the process exits', async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'tests still running',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  const end = {
    kind: 'result' as const,
    result: 'all green',
    output: null,
    usage: buildMockTurnUsage(),
  };

  turn.writeReading({ kind: 'end', end });
  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  const ends = ctx.recordTurnEvent.mock.calls
    .map((call) => call[2])
    .filter((record) => record.kind === 'ended');

  expect({ result: session.result, ends, logged: ctx.logged }).toStrictEqual({
    result: 'all green',
    ends: [
      {
        kind: 'ended',
        number: 1,
        end: { ...end, usage: { ...end.usage, durationMs: expect.toBeNumber() } },
      },
    ],
    logged: [],
  });
});

test('it passes the totals of the latest end that reported them to the next turn', async () => {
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

  const [first] = ctx.headless.turns;

  invariant(first);

  const totals = buildMockTurnUsage({ inputTokens: 1500 });

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'waiting', output: null, usage: buildMockTurnUsage() },
    totals: buildMockTurnUsage({ inputTokens: 1000 }),
  });

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'all green', output: null, usage: buildMockTurnUsage() },
    totals,
  });

  first.writeReading({
    kind: 'end',
    end: { kind: 'failed', reason: 'agent_error', detail: 'crashed', usage: null },
  });

  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'second');

  expect(ctx.headless.turns.at(-1)?.request.priorTotals).toStrictEqual(totals);
});

test('it passes zeroed totals to the next turn after a turn whose process reports another agent session past its first end', async () => {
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

  const [first] = ctx.headless.turns;

  invariant(first);

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'waiting', output: null, usage: buildMockTurnUsage() },
    totals: buildMockTurnUsage({ inputTokens: 1000 }),
  });

  first.writeReading({ kind: 'started', agentSessionID: toAgentSessionID('a-2') });
  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'second');

  const second = ctx.headless.turns.at(-1);

  invariant(second);

  expect(pick(second.request, ['resume', 'priorTotals'])).toStrictEqual({
    resume: toAgentSessionID('a-2'),
    priorTotals: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      turns: 0,
      durationMs: 0,
      models: {},
    },
  });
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  const before = ctx.queries.length;

  turn.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  turn.exit(0);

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

test("it shows the output a process writes after its first end on the session's screen, and logs nothing", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'waiting', output: null, usage: buildMockTurnUsage() },
  });

  turn.writeReading({ kind: 'output', text: 'the background task finished\r\n' });

  expect({ output: ctx.output, logged: ctx.logged }).toStrictEqual({
    output: ['the background task finished\r\n'],
    logged: [],
  });
});

test('it writes no output that a process reports after its turn was stopped past its first end, and logs nothing', async () => {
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

  const [turn] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(turn);
  invariant(runtime);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'waiting', output: null, usage: buildMockTurnUsage() },
  });

  turn.writeReading({ kind: 'output', text: 'still running\r\n' });

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  turn.writeReading({ kind: 'output', text: 'late\r\n' });

  expect({ output: ctx.output, logged: ctx.logged }).toStrictEqual({
    output: ['still running\r\n'],
    logged: [],
  });
});

test('it ends a stopped turn as failed with stopped, and kills its process', async () => {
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

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  expect({
    turn: ctx.recordTurnEvent.mock.lastCall?.[2],
    state: session.state,
    stopped: ctx.headless.turns.map((turn) => turn.isKilled()),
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

test("it publishes the exit of a stopped turn's process once the process exits", async () => {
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

  const arranged = ctx.stateEvents.length;

  await runtime.stopHeadlessRun('start');

  expect(ctx.stateEvents.slice(arranged)).toStrictEqual([
    { state: 'error', turnRunning: true },
    { state: 'error', turnRunning: false },
  ]);
});

test('it publishes one state event for the start of a turn and one for its end', async () => {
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

  const arranged = ctx.stateEvents.length;

  ctx.startTurn(session.id, 'first');

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'done', output: null, usage: buildMockTurnUsage() },
  });

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  expect(ctx.stateEvents.slice(arranged)).toStrictEqual([
    { state: 'working', turnRunning: true },
    { state: 'done', turnRunning: false },
  ]);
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

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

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

test("it starts no second turn while a stopped turn's process still runs", async () => {
  const ctx = await setupTest();

  ctx.headless.holdKilledExits();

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

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  const second = ctx.startTurn(session.id, 'then this');

  expect({ second, turns: ctx.headless.turns.length }).toStrictEqual({ second: false, turns: 1 });
});

test("it keeps a turn queued while a stopped turn's process still runs, for a stop that starts later turns", async () => {
  const ctx = await setupTest();

  ctx.headless.holdKilledExits();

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

  const [turn] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(turn);
  invariant(runtime);

  const stopping = runtime.stopHeadlessRun('start');

  runtime.queuedTurns.push({ number: 2, prompt: 'then this', isStored: true });
  turn.exit(null);

  await stopping;

  expect(runtime.queuedTurns).toStrictEqual([{ number: 2, prompt: 'then this', isStored: true }]);
});

test('it keeps a turn queued after a stop when the run is stopped again', async () => {
  const ctx = await setupTest();

  ctx.headless.holdKilledExits();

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

  const [turn] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(turn);
  invariant(runtime);

  const stopping = runtime.stopHeadlessRun('start');

  runtime.queuedTurns.push({ number: 2, prompt: 'then this', isStored: true });

  ignoreRejection(
    runtime.stopHeadlessRun('end'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  turn.exit(null);

  await stopping;

  expect(runtime.queuedTurns).toStrictEqual([{ number: 2, prompt: 'then this', isStored: true }]);
});

test("it ends a turn queued while a stopped turn's process still runs as stopped, for a stop a terminal follows", async () => {
  const ctx = await setupTest();

  ctx.headless.holdKilledExits();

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

  const [turn] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(turn);
  invariant(runtime);

  const stopping = runtime.stopHeadlessRun('end');

  runtime.queuedTurns.push({ number: 2, prompt: 'then this', isStored: true });
  turn.exit(null);

  await stopping;

  expect({
    last: ctx.recordTurnEvent.mock.lastCall?.[2],
    queued: runtime.queuedTurns,
  }).toStrictEqual({
    last: {
      kind: 'ended',
      number: 2,
      end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
    },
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

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  expect({
    state: session.state,
    turn: ctx.recordTurnEvent.mock.lastCall?.[2].kind,
  }).toStrictEqual({ state: 'exited', turn: 'ended' });
});

test("it lists a killed headless session as exited but its harness as running until the stopped turn's process exits", async () => {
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
  ctx.headless.holdKilledExits();
  ctx.startTurn(session.id, 'keep going');

  await ctx.manager.kill(session.id, true);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  expect(ctx.readLifecycle(session.id)).toStrictEqual({
    state: 'exited',
    alive: true,
    harness: 'running',
    vm: 'none',
  });
});

test('it lists the end of a turn whose process the provider lost as unconfirmed', async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.lose();

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  expect(
    ctx.manager.collectDescriptors().find((descriptor) => descriptor.id === session.id)?.lifecycle,
  ).toStrictEqual({
    desired: 'run',
    vm: 'none',
    harness: 'exited',
    attachment: 'local',
    endConfirmed: false,
  });
});

test('it records no end for a turn whose run is abandoned, and kills its process', async () => {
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

  expect({ ends, stopped: ctx.headless.turns.map((turn) => turn.isKilled()) }).toStrictEqual({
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

  const [first] = ctx.headless.turns;

  invariant(first);

  const totals = buildMockTurnUsage({ inputTokens: 1000 });

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'step one done', output: null, usage: buildMockTurnUsage() },
    totals,
  });

  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'second');

  expect(ctx.headless.turns.map((turn) => turn.request.priorTotals)).toStrictEqual([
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

  const [first] = ctx.headless.turns;

  invariant(first);

  const totals = buildMockTurnUsage({ inputTokens: 1000 });

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'step one done', output: null, usage: buildMockTurnUsage() },
    totals,
  });

  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'second');

  const [, second] = ctx.headless.turns;

  invariant(second);

  second.writeReading({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'error_during_execution',
      usage: buildMockTurnUsage({ inputTokens: 0 }),
    },
  });

  second.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledTimes(2);
  });

  ctx.startTurn(session.id, 'third');

  expect(ctx.headless.turns.map((turn) => turn.request.priorTotals)).toStrictEqual([
    undefined,
    totals,
    totals,
  ]);
});

test('it passes zeroed totals to the next turn after a turn whose conversation reset and whose process exited with no end', async () => {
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

  const [first] = ctx.headless.turns;

  invariant(first);

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'step one done', output: null, usage: buildMockTurnUsage() },
    totals: buildMockTurnUsage({ inputTokens: 1000 }),
  });

  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'second');

  const [, second] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(second);
  invariant(runtime);

  second.writeReading({ kind: 'reset' });
  second.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledTimes(2);
  });

  ctx.startTurn(session.id, 'third');

  expect(ctx.headless.turns.at(-1)?.request.priorTotals).toStrictEqual({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 0,
    durationMs: 0,
    models: {},
  });
});

test("it passes zeroed totals to the next turn after a turn whose conversation reset after its process's first end", async () => {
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

  const [first] = ctx.headless.turns;

  invariant(first);

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'waiting', output: null, usage: buildMockTurnUsage() },
    totals: buildMockTurnUsage({ inputTokens: 1000 }),
  });

  first.writeReading({ kind: 'reset' });
  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'second');

  expect(ctx.headless.turns.at(-1)?.request.priorTotals).toStrictEqual({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 0,
    durationMs: 0,
    models: {},
  });
});

test('it passes zeroed totals to the next turn after a stopped turn whose conversation reset', async () => {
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

  const [first] = ctx.headless.turns;

  invariant(first);

  first.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'step one done', output: null, usage: buildMockTurnUsage() },
    totals: buildMockTurnUsage({ inputTokens: 1000 }),
  });

  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'second');

  const [, second] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(second);
  invariant(runtime);

  second.writeReading({ kind: 'reset' });

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledTimes(2);
  });

  ctx.startTurn(session.id, 'third');

  expect(ctx.headless.turns.at(-1)?.request.priorTotals).toStrictEqual({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 0,
    durationMs: 0,
    models: {},
  });
});

test("it keeps the agent session that a started reading after a turn's first end reports", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'all green', output: null, usage: buildMockTurnUsage() },
  });

  turn.writeReading({ kind: 'started', agentSessionID: toAgentSessionID('a-late') });

  expect({ agentSessionID: session.agentSessionID, logged: ctx.logged }).toStrictEqual({
    agentSessionID: toAgentSessionID('a-late'),
    logged: [],
  });
});

test("it records the newest end a turn's process wrote when a stop comes before the process exits", async () => {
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

  const [turn] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(turn);
  invariant(runtime);

  const end = { kind: 'done' as const };

  turn.writeReading({
    kind: 'end',
    end: { kind: 'failed', reason: 'agent_error', detail: 'waiting', usage: null },
  });

  turn.writeReading({ kind: 'end', end });

  ignoreRejection(
    runtime.stopHeadlessRun('start'),
    'the stop only resolves, and the test checks what it changes at once',
  );

  expect(ctx.recordTurnEvent.mock.lastCall?.[2]).toStrictEqual({ kind: 'ended', number: 1, end });
});

test('it records no end for an abandoned turn whose process wrote its end and had not exited', async () => {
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

  const [turn] = ctx.headless.turns;
  const runtime = ctx.runtimes.get(session.id);

  invariant(turn);
  invariant(runtime);

  turn.writeReading({ kind: 'end', end: { kind: 'done' } });
  runtime.dispose();

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  const ends = ctx.recordTurnEvent.mock.calls.filter((call) => call[2].kind === 'ended');

  expect(ends).toStrictEqual([]);
});

test("it reports a turn's duration as the daemon timed it, from the turn's start to its process's exit", async () => {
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  clock.advance(4000);

  turn.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: buildMockTurnUsage({
        durationMs: 5,
        models: { 'model-a': buildMockTurnUsage({ durationMs: 5 }) },
      }),
    },
  });

  clock.advance(900);
  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  expect(ctx.recordTurnEvent.mock.lastCall?.[2]).toStrictEqual({
    kind: 'ended',
    number: 1,
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: expect.objectContaining({
        durationMs: 4900,
        models: { 'model-a': expect.objectContaining({ durationMs: 4900 }) },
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

  const [turn] = ctx.headless.turns;

  invariant(turn);

  setBackMs = 5000;

  turn.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'all green',
      output: null,
      usage: buildMockTurnUsage({ models: { 'model-a': buildMockTurnUsage() } }),
    },
  });

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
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

test('it ends the turn whose process fails to start, and starts the next turn', async () => {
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
  ctx.headless.throwOnNextTurn(new Error('the settings file is gone'));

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
        detail: 'headless turn failed to start: the settings file is gone',
        usage: null,
      },
    },
    state: 'error',
  });

  expect(ctx.startTurn(session.id, 'second')).toBeTrue();
});

test('it publishes a turn whose process fails to start as ended, in one error event with no running turn', async () => {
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
  ctx.headless.throwOnNextTurn(new Error('the settings file is gone'));

  const arranged = ctx.stateEvents.length;

  expect(() => ctx.startTurn(session.id, 'first')).toThrow();

  expect(ctx.stateEvents.slice(arranged)).toStrictEqual([
    { state: 'working', turnRunning: true },
    { state: 'error', turnRunning: false },
  ]);
});

test("it writes the plan's files into the session's folder before the turn's process starts", async () => {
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
  ctx.headless.planFiles({ 'turn/schema.json': '{"type":"object"}' });
  ctx.startTurn(session.id, 'keep going');

  await ctx.headless.waitForTurn(0);

  const written = await Bun.file(
    join(ctx.directory, 'sessions', session.id, 'turn', 'schema.json'),
  ).text();

  expect(written).toBe('{"type":"object"}');
});

test("it starts no turn's process until the plan's files are written", async () => {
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
  ctx.headless.planFiles({ 'turn/schema.json': '{"type":"object"}' });
  ctx.holdFileWrites();
  ctx.startTurn(session.id, 'keep going');

  await waitFor(() => {
    expect(ctx.fileWrites).toBeArrayOfSize(1);
  });

  expect(ctx.headless.turns).toStrictEqual([]);
});

test('it starts no process for a turn stopped while its files are written, and the stop resolves once the write ends', async () => {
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
  ctx.headless.planFiles({ 'turn/schema.json': '{"type":"object"}' });

  const held = ctx.holdFileWrites();

  ctx.startTurn(session.id, 'keep going');

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  const stopped = runtime.stopHeadlessRun('start');

  held.resolve();

  await stopped;

  expect({
    turn: ctx.recordTurnEvent.mock.lastCall?.[2],
    processes: ctx.headless.turns,
    isRunFree: runtime.headlessRun === null,
  }).toStrictEqual({
    turn: {
      kind: 'ended',
      number: 1,
      end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
    },
    processes: [],
    isRunFree: true,
  });
});

test('it ends a turn whose files fail to write as failed with agent_error, frees the run, and logs the failure', async () => {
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
  ctx.headless.planFiles({ 'turn/schema.json': '{"type":"object"}' });

  const held = ctx.holdFileWrites();

  ctx.startTurn(session.id, 'keep going');
  held.reject(new Error('the disk is full'));

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  expect({
    turn: ctx.recordTurnEvent.mock.lastCall?.[2],
    isRunFree: ctx.runtimes.get(session.id)?.headlessRun === null,
    logged: ctx.logged,
  }).toStrictEqual({
    turn: {
      kind: 'ended',
      number: 1,
      end: {
        kind: 'failed',
        reason: 'agent_error',
        detail: 'headless turn failed to start: the disk is full',
        usage: null,
      },
    },
    isRunFree: true,
    logged: [`atc headless turn of session ${session.id} failed to start: the disk is full`],
  });
});

test("it plans a turn on a remote host with the session's folder under the host's guest folder, and writes the plan's files there", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'box',
  });

  ctx.manager.yankHeadless(session.id);
  ctx.headless.planFiles({ 'turn/schema.json': '{"type":"object"}' });
  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  const directory = join(ctx.directory, 'guest', 'sessions', session.id);

  expect({
    planned: turn.request.directory,
    written: ctx.remoteFileWrites.map((write) => pick(write, ['directory', 'host'])),
  }).toStrictEqual({
    planned: directory,
    written: [{ directory, host: session.hostKey }],
  });
});

test("it starts a turn on a host that takes its credential from the broker under the host's binding, with the auth env of the host's launch", async () => {
  const ctx = await setupTest();

  ctx.broker.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.broker.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    agent: 'glm',
    target: 'vault',
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  const tickets: LaunchTicket[] = [];

  await turn.spec.admit?.('start', (ticket) => {
    tickets.push(ticket);
  });

  expect({
    requireBroker: turn.spec.requireBroker,
    pending: ctx.authBinder.countPendingAdmissions(session.hostKey),
    refusal: tickets[0]?.check(),
    token: turn.spec.env['ANTHROPIC_AUTH_TOKEN'],
    revision: turn.request.guest?.auth?.revision,
  }).toStrictEqual({
    requireBroker: true,
    pending: 1,
    refusal: null,
    token: 'broker-placeholder',
    revision: 1,
  });
});

test("it ends a turn as host_unavailable when its host's broker gives no answer", async () => {
  const ctx = await setupTest();

  ctx.broker.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.broker.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    agent: 'glm',
    target: 'vault',
  });

  ctx.manager.yankHeadless(session.id);
  ctx.broker.setVersionFailures(1);
  ctx.startTurn(session.id, 'keep going');

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  expect(ctx.recordTurnEvent.mock.lastCall?.[2]).toStrictEqual({
    kind: 'ended',
    number: 1,
    end: {
      kind: 'failed',
      reason: 'host_unavailable',
      detail:
        'headless turn failed to start: the stub-remote broker refused a runtime auth call: the broker did not answer',
      usage: null,
    },
  });
});

test("it hands a remote turn's relayed connections to the daemon under a binding that the turn's start made current", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'box',
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  const relay: HarnessRelay = {
    onLine: () => {},
    onClose: () => {},
    onEnd: () => {},
    writeLine: () => Promise.resolve(),
    close: () => {},
  };

  turn.spec.relay?.onRelay(relay);
  const current = ctx.manager.sessions.find((x) => x.id === session.id);

  invariant(current !== undefined, 'expected the session listed');

  expect({
    session: turn.spec.relay?.session,
    relays: ctx.relays,
  }).toStrictEqual({
    session: session.id,
    relays: [
      {
        binding: {
          sessionID: session.id,
          target: 'box',
          targetIdentity: 'remote:test',
          hostKey: session.hostKey,
          epoch: current.bridgeEpoch,
        },
        relay,
      },
    ],
  });
});

test("it keeps the session's bridge binding for a remote turn stopped before its process starts", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'box',
  });

  ctx.manager.yankHeadless(session.id);
  ctx.headless.planFiles({ 'turn/schema.json': '{"type":"object"}' });

  const listed = ctx.manager.sessions.find((x) => x.id === session.id);
  const runtime = ctx.runtimes.get(session.id);

  invariant(listed !== undefined && runtime !== undefined, 'expected the session listed');

  const epoch = listed.bridgeEpoch;
  const held = ctx.holdFileWrites();

  ctx.startTurn(session.id, 'keep going');

  const stopped = runtime.stopHeadlessRun('start');

  held.resolve();

  await stopped;

  expect({ epoch: listed.bridgeEpoch, processes: ctx.headless.turns }).toStrictEqual({
    epoch,
    processes: [],
  });
});

test('it plans a remote turn of a session with atc access to reach atc through the MCP server of its guest', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'box',
    atcAccess: ['read'],
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  expect(turn.request.atcMCP).toBeTrue();
});

test("it writes only the turn plan's files to a remote host before each turn, and none of the terminal launch's", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    agent: 'sower',
    target: 'box',
  });

  ctx.manager.yankHeadless(session.id);

  const spawnWrites = ctx.remoteFileWrites.length;

  ctx.headless.planFiles({ 'turn/schema.json': '{"type":"object"}' });
  ctx.startTurn(session.id, 'keep going');

  await ctx.headless.waitForTurn(0);

  expect(
    ctx.remoteFileWrites.slice(spawnWrites).map((write) => pick(write, ['directory', 'host'])),
  ).toStrictEqual([
    { directory: join(ctx.directory, 'guest', 'sessions', session.id), host: session.hostKey },
  ]);
});

test('it puts the host of a headless session to sleep once its turn ends, and reports it asleep', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  turn.writeReading({
    kind: 'end',
    end: { kind: 'result', result: 'done', output: null, usage: buildMockTurnUsage() },
  });

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.readLifecycle(session.id)?.vm).toBe('asleep');
  });

  expect(ctx.sleeps).toStrictEqual([session.hostKey]);
});

test('it keeps the host awake while another turn of the session is queued', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.startTurn(session.id, 'first');

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.queuedTurns.push({ number: 2, prompt: 'second', isStored: true });

  const turn = await ctx.headless.waitForTurn(0);

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  await Promise.resolve();

  const whileQueued = { sleeps: [...ctx.sleeps], vm: ctx.readLifecycle(session.id)?.vm };

  runtime.queuedTurns.shift();
  ctx.startTurn(session.id, 'second');

  const second = await ctx.headless.waitForTurn(1);

  second.exit(0);

  await waitFor(() => {
    expect(ctx.readLifecycle(session.id)?.vm).toBe('asleep');
  });

  expect({ whileQueued, sleeps: ctx.sleeps }).toStrictEqual({
    whileQueued: { sleeps: [], vm: 'awake' },
    sleeps: [session.hostKey],
  });
});

test('it keeps the host awake while a sub-session turn runs on it, and sleeps it after the last turn', async () => {
  const ctx = await setupTest();

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'parent',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'child',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-2'),
    target: 'sleeper',
    mode: 'headless',
    parent: parent.id,
  });

  ctx.startTurn(parent.id, 'first');
  ctx.startTurn(child.id, 'second');

  const first = await ctx.headless.waitForTurn(0);
  const second = await ctx.headless.waitForTurn(1);

  first.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  await Promise.resolve();

  const afterFirst = [...ctx.sleeps];

  second.exit(0);

  await waitFor(() => {
    expect(ctx.sleeps).toHaveLength(1);
  });

  expect({ afterFirst, hostKey: child.hostKey === parent.hostKey }).toStrictEqual({
    afterFirst: [],
    hostKey: true,
  });
});

test('it puts the host to sleep at once when an idle headless session is stopped', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  const outcome = await ctx.manager.kill(session.id, true);

  expect({ outcome, sleeps: ctx.sleeps, vm: ctx.readLifecycle(session.id)?.vm }).toStrictEqual({
    outcome: 'stopped',
    sleeps: [session.hostKey],
    vm: 'asleep',
  });
});

test('it keeps the host awake when the provider lost the process of the turn that ended', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  turn.lose();

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  await Promise.resolve();

  expect({ sleeps: ctx.sleeps, vm: ctx.readLifecycle(session.id)?.vm }).toStrictEqual({
    sleeps: [],
    vm: 'awake',
  });
});

test('it reports every session on a host awake when a turn wakes the host', async () => {
  const ctx = await setupTest();

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'parent',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'child',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-2'),
    target: 'sleeper',
    mode: 'headless',
    parent: parent.id,
  });

  await ctx.manager.kill(child.id, true);

  const asleep = ctx.readLifecycle(child.id)?.vm;

  ctx.startTurn(parent.id, 'wake up');

  await ctx.headless.waitForTurn(0);

  expect({ asleep, awake: ctx.readLifecycle(child.id)?.vm }).toStrictEqual({
    asleep: 'asleep',
    awake: 'awake',
  });
});

test('it keeps the host awake and still reports the stop when the sleep fails', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.failSleeps(new Error('another owner holds a lease'));

  const outcome = await ctx.manager.kill(session.id, true);

  expect({
    outcome,
    vm: ctx.readLifecycle(session.id)?.vm,
    logged: ctx.logged.some((line) => line.includes('another owner holds a lease')),
  }).toStrictEqual({ outcome: 'stopped', vm: 'awake', logged: true });
});

test('it never puts the host to sleep for a target that cannot sleep', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'box',
    mode: 'headless',
  });

  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  turn.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  await ctx.manager.kill(session.id, true);

  expect(ctx.remoteSleeps).toStrictEqual([]);
});

test('it keeps the host awake on a later turn-end sleep while a lost turn may still run there', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-worker'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  turn.lose();

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  await ctx.manager.sleepHeadlessHost(session);

  expect({ sleeps: ctx.sleeps, vm: ctx.readLifecycle(session.id)?.vm }).toStrictEqual({
    sleeps: [],
    vm: 'awake',
  });
});

test('it puts the host to sleep when a session whose turn was lost is stopped', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-worker'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.startTurn(session.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  turn.lose();

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  const outcome = await ctx.manager.kill(session.id, true);

  expect({ outcome, sleeps: ctx.sleeps, vm: ctx.readLifecycle(session.id)?.vm }).toStrictEqual({
    outcome: 'stopped',
    sleeps: [session.hostKey],
    vm: 'asleep',
  });
});

test('it leaves the other sessions on a host as they read when a host read reports one awake', async () => {
  const ctx = await setupTest();

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'parent',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-parent'),
    target: 'sleeper',
    mode: 'headless',
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'child',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-child'),
    target: 'sleeper',
    mode: 'headless',
    parent: parent.id,
  });

  await ctx.manager.kill(child.id, true);

  ctx.manager.updateHeadlessLifecycle(parent.id, { vm: 'awake' });

  expect({
    parent: ctx.readLifecycle(parent.id)?.vm,
    child: ctx.readLifecycle(child.id)?.vm,
  }).toStrictEqual({ parent: 'awake', child: 'asleep' });
});

test("it keeps a shared host awake when a sub-session is stopped while its parent's lost turn may still run", async () => {
  const ctx = await setupTest();

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'parent',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-parent'),
    target: 'sleeper',
    mode: 'headless',
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'child',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-child'),
    target: 'sleeper',
    mode: 'headless',
    parent: parent.id,
  });

  ctx.startTurn(parent.id, 'keep going');

  const turn = await ctx.headless.waitForTurn(0);

  turn.lose();

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  await ctx.manager.kill(child.id, true);

  expect({ sleeps: ctx.sleeps, vm: ctx.readLifecycle(parent.id)?.vm }).toStrictEqual({
    sleeps: [],
    vm: 'awake',
  });
});

test("it keeps the host awake after a later turn's exit while an earlier lost turn may still run", async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-worker'),
    target: 'sleeper',
    mode: 'headless',
  });

  ctx.startTurn(session.id, 'keep going');

  const lost = await ctx.headless.waitForTurn(0);

  lost.lose();

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledOnce();
  });

  ctx.startTurn(session.id, 'and again');

  const later = await ctx.headless.waitForTurn(1);

  later.exit(0);

  await waitFor(() => {
    expect(ctx.onEnded).toHaveBeenCalledTimes(2);
  });

  await ctx.manager.sleepHeadlessHost(session);

  expect({ sleeps: ctx.sleeps, vm: ctx.readLifecycle(session.id)?.vm }).toStrictEqual({
    sleeps: [],
    vm: 'awake',
  });
});

test('it asks once to put a host to sleep when a session and the sub-session on its host are stopped', async () => {
  const ctx = await setupTest();

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'parent',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-parent'),
    target: 'sleeper',
    mode: 'headless',
  });

  await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'child',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-child'),
    target: 'sleeper',
    mode: 'headless',
    parent: parent.id,
  });

  await ctx.manager.kill(parent.id, true);

  expect(ctx.sleeps).toStrictEqual([parent.hostKey]);
});
