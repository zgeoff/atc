import { Database } from 'bun:sqlite';
import { expect, mock, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import type { AgentAdapter, ExecutionProvider } from '@atc/plugin-api';
import { buildMockAgentProfile } from '@atc/plugin-api/test-utils/build-mock-agent-profile';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnRecord } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { seedReadyMaterialization } from '@atc/store/test-utils/seed-ready-materialization';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { SessionID, TurnEnd } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildTargetAccessFromGrants } from '../auth/build-target-access-from-grants';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createSessionHandoff } from './create-session-handoff';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSessionTurns } from './create-session-turns';
import { startHeadlessTurn as runHeadlessTurn } from './start-headless-turn';

interface SetupTestConfig {
  readonly adapter: AgentAdapter;
  readonly startProcess?: ExecutionProvider['startProcess'];
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-session-handoff-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const db = new Database(dbPath);

  registerTestCleanup(() => {
    db.close();
  });

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    clock,
    ...(config.startProcess === undefined ? {} : { startProcess: config.startProcess }),
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [config.adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const runningTurnEnds = new Map<SessionID, () => void>();

  // A queued turn's start, which runs no process: the turn holds the session's run until the test
  // ends it.
  const startQueuedTurn = mock<
    (sessionID: SessionID, number: number, prompt: string, onEnded: () => void) => boolean
  >((sessionID, _number, _prompt, onEnded) => {
    const runtime = runtimes.get(sessionID);

    invariant(runtime);

    const run = {
      stop: () => {
        runtime.headlessRun = null;

        return Promise.resolve();
      },
      abandon: () => {
        runtime.headlessRun = null;
      },
    };

    runtime.headlessRun = run;

    runningTurnEnds.set(sessionID, () => {
      if (runtime.headlessRun === run) {
        runtime.headlessRun = null;
      }

      onEnded();
    });

    return true;
  });

  // Each turn record reaches the store as the daemon's hook intake writes it, so a test can read
  // the stored turn back.
  const recordTurn = mock<
    (sessionID: SessionID, ev: Readonly<AdapterEvent> | null, turn: TurnRecord) => void
  >((sessionID, ev, turn) => {
    manager.background.run(`turn record session=${sessionID}`, () =>
      store.recordTurnEvent(
        { atcId: sessionID, event: 'HeadlessTurn', payload: {} },
        ev,
        clock.now(),
        turn,
      ),
    );
  });

  const turns = createSessionTurns({
    manager,
    store,
    findRuntime: (id) => runtimes.get(id),
    startTurn: startQueuedTurn,
    recordTurn,
  });

  const scheduleResize = mock<(sessionID: SessionID) => void>();

  const handoff = createSessionHandoff({
    manager,
    findRuntime: (id) => runtimes.get(id),
    ejectExitWaitMs: 4000,
    turns,
    scheduleResize,
  });

  return {
    directory: temporaryDirectory.path,
    db,
    store,
    clock,
    provider,
    manager,
    runtimes,
    turns,
    scheduleResize,
    handoff,
    readStarted: () => startQueuedTurn.mock.calls.map(([, number, prompt]) => [number, prompt]),
    endRunningTurn: (sessionID: SessionID) => {
      const end = runningTurnEnds.get(sessionID);

      invariant(end);
      end();
    },
    readEnded: () =>
      recordTurn.mock.calls
        .map((call) => call[2])
        .flatMap((turn) => (turn.kind === 'ended' ? [[turn.number, turn.end]] : [])),
    startTurn: (sessionID: SessionID, prompt: string) =>
      runHeadlessTurn({
        manager,
        findRuntime: (id) => runtimes.get(id),
        sessionID,
        number: 1,
        prompt,
        recordTurnEvent: () => {},
        reporterSocket: join(temporaryDirectory.path, 'reporter.sock'),
        stateDir: temporaryDirectory.path,
        onEnded: () => {},
      }),
  };
}

test("it ends the terminal's running turn as stopped when the session is ejected", async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.typedTurn = 3;

  await ctx.handoff.yankSession(session.id, 'finish the review');

  expect(ctx.readEnded()).toStrictEqual([
    [3, { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null }],
  ]);
});

test('it ends the terminal of an ejected session and queues its turn once the terminal exits', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review');

  expect(ejected).toStrictEqual({ turn: 1 });
  expect(session.mode).toBe('headless');

  await waitFor(
    () => {
      expect(terminal.readExit()).not.toBeNull();
    },
    { timeoutMs: 2000 },
  );

  await waitFor(() => {
    expect(ctx.readStarted()).toStrictEqual([[1, 'finish the review']]);
  });
});

test('it answers the handoff turn once the store holds it, while the terminal has not exited', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review');

  expect({
    ejected,
    stored: await ctx.store.readTurn(session.id, 1),
    started: ctx.readStarted(),
  }).toStrictEqual({
    ejected: { turn: 1 },
    stored: { number: 1, state: 'queued', end: null },
    started: [],
  });
});

test('it answers turn 2 for an eject of a terminal whose turn 1 is queued, and runs turn 1 first', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.turns.addTurn(session.id, 'run the linter', null);

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review');

  await waitFor(() => {
    expect(ctx.readStarted()).toHaveLength(1);
  });

  const whileTurnOneRuns = ctx.readStarted();

  ctx.endRunningTurn(session.id);

  await waitFor(() => {
    expect(ctx.readStarted()).toHaveLength(2);
  });

  expect({ ejected, whileTurnOneRuns, started: ctx.readStarted() }).toStrictEqual({
    ejected: { turn: 2 },
    whileTurnOneRuns: [[1, 'run the linter']],
    started: [
      [1, 'run the linter'],
      [2, 'finish the review'],
    ],
  });
});

test('it refuses to eject a session with no runtime, and keeps its terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.runtimes.delete(session.id);

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review');

  expect({
    ejected,
    mode: session.mode,
    exit: ctx.provider.harnesses[0]?.readExit(),
  }).toStrictEqual({ ejected: 'missing', mode: 'pty', exit: null });
});

test('it refuses to eject a session whose agent runs no headless turns', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review');

  expect(ejected).toBe('unsupported');
});

test('it refuses to eject a session whose conversation its agent cannot resume', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      headless: buildStubHeadlessTurns().headless,
      canResume: () => false,
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review');

  expect(ejected).toBe('no_transcript');
  expect(session.mode).toBe('pty');
});

test('it refuses to eject a session the manager does not hold', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });
  const ejected = await ctx.handoff.yankSession(toSessionID('s-gone'), 'finish the review');

  expect(ejected).toBe('missing');
});

test('it starts a terminal that resumes an ended session and sizes it for its clients', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(session.pty).toBeNull();
  });

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, null);

  const [, revived] = ctx.provider.harnesses;

  invariant(revived);

  expect(adopted).toBe('ok');
  expect(ctx.provider.harnesses).toHaveLength(2);

  expect({ cols: revived.spec.cols, rows: revived.spec.rows }).toStrictEqual({
    cols: 100,
    rows: 30,
  });

  expect(ctx.scheduleResize).toHaveBeenCalledExactlyOnceWith(session.id);
});

test('it stops the headless run of a session it adopts', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  const stop = mock(() => Promise.resolve());

  runtime.headlessRun = { stop, abandon: () => {} };

  await ctx.handoff.adoptSession(session.id, 100, 30, null);

  expect(stop).toHaveBeenCalledOnce();
});

test('it refuses to adopt a session outside the access', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const access = buildTargetAccessFromGrants([
    { target: 'remote-vm', targetIdentity: 'remote-vm:elsewhere' },
  ]);

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, access);

  expect(adopted).toBe('missing');
  expect(ctx.provider.harnesses).toHaveLength(1);
});

test('it refuses to adopt a session whose conversation its agent cannot resume', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), canResume: () => false },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, null);

  expect(adopted).toBe('no_transcript');
});

test('it refuses to adopt a session whose agent now takes the broker credential on a target that reaches no broker, and starts no terminal', async () => {
  let isBrokered = false;

  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      findAuthSelection: () =>
        isBrokered
          ? {
              brokerRequired: true,
              gateway: {
                id: 'glm',
                baseURL: 'https://api.z.ai/api/anthropic',
                auth: { profiles: ['glm'], placeholderEnv: {} },
              },
              profiles: new Map(),
            }
          : null,
    },
  });

  const workspace = {
    repoURL: 'file:///src',
    sha: 'a'.repeat(40),
    ref: 'main',
    materializedAt: 1,
  };

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    materialize: () => Promise.resolve({ workspace, branch: null, withheldEnv: [] }),
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(session.pty).toBeNull();
  });

  const recorded = await seedReadyMaterialization(
    { store: ctx.store, clock: ctx.clock },
    { sessionID: session.id, target: 'local', directory: ctx.directory, sourceKind: 'path' },
  );

  isBrokered = true;

  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  await expect(adopted).rejects.toMatchObject({ code: 'auth_target_unsupported' });

  const stored = await ctx.store.readMaterialization(session.id);

  expect(ctx.provider.harnesses).toHaveLength(1);
  expect(session.workspace).toStrictEqual(workspace);
  expect(stored).toStrictEqual(recorded);
});

test('it refuses to eject a session that never reported an agent session id', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const ejected = await ctx.handoff.yankSession(session.id, 'finish the review');

  expect(ejected).toBe('missing');
  expect(session.mode).toBe('pty');
});

test('it waits for no exit and queues no turn for a refused eject', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  await ctx.handoff.yankSession(session.id, 'finish the review');

  expect({
    pending: ctx.clock.collectPending(),
    queued: ctx.runtimes.get(session.id)?.queuedTurns,
  }).toStrictEqual({ pending: [], queued: [] });
});

test('it starts a terminal for a headless session whose turn ended, and lists it as working', async () => {
  const headless = buildStubHeadlessTurns();

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: { ...buildStubHarnessAdapter(), headless: headless.headless },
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
  ctx.startTurn(session.id, 'keep going');

  const [run] = headless.turns;

  invariant(run);

  run.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'wrapped up cleanly',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  run.exit(0);

  const adopted = await ctx.handoff.adoptSession(session.id, 90, 28, null);

  expect(adopted).toBe('ok');

  expect({ mode: session.mode, alive: session.pty !== null, state: session.state }).toStrictEqual({
    mode: 'pty',
    alive: true,
    state: 'working',
  });
});

test("it plans the terminal of an adopted headless session only once its running turn's process has exited", async () => {
  const headless = buildStubHeadlessTurns();
  const adapter = buildStubHarnessAdapter();
  const planSpawn = adapter.planSpawn;
  const exitedAtTerminalPlan: boolean[] = [];
  let isTurnExited = false;

  headless.holdKilledExits();

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: {
      ...adapter,
      headless: headless.headless,
      planSpawn: (opts, session) => {
        exitedAtTerminalPlan.push(isTurnExited);

        return planSpawn(opts, session);
      },
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  exitedAtTerminalPlan.splice(0);
  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = headless.turns;

  invariant(run);

  const adopting = ctx.handoff.adoptSession(session.id, 90, 28, null);

  await expect(
    waitFor(
      () => {
        expect(exitedAtTerminalPlan).not.toBeEmpty();
      },
      { timeoutMs: 200 },
    ),
  ).toReject();

  isTurnExited = true;

  run.exit(null);

  expect({ adopted: await adopting, exitedAtTerminalPlan }).toStrictEqual({
    adopted: 'ok',
    exitedAtTerminalPlan: [true],
  });
});

test('it stops the headless run of a session whose adopt is refused while its terminal is set up', async () => {
  const headless = buildStubHeadlessTurns();
  let isRefusing = false;

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: {
      ...buildStubHarnessAdapter(),
      headless: headless.headless,
      planSpawn: () => {
        if (isRefusing) {
          throw new AtcError('unsupported_operation', 'the agent refuses this start');
        }

        return { bin: 'stub-harness', args: [] };
      },
    },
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
  ctx.startTurn(session.id, 'keep going');

  isRefusing = true;

  const adopted = ctx.handoff.adoptSession(session.id, 80, 24, null);

  await expect(adopted).rejects.toMatchObject({ code: 'unsupported_operation' });

  expect(headless.turns.map((run) => run.isKilled())).toStrictEqual([true]);
  expect(session.mode).toBe('headless');
});

test('it keeps the headless run of a session whose adopt is refused for a plugin folder that is gone', async () => {
  const headless = buildStubHeadlessTurns();

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: { ...buildStubHarnessAdapter(), headless: headless.headless },
  });

  const folder = join(ctx.directory, 'plugins', 'band');

  mkdirSync(folder, { recursive: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    overrides: { pluginDirs: [folder] },
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  rmSync(folder, { recursive: true });

  const adopted = ctx.handoff.adoptSession(session.id, 80, 24, null);

  await expect(adopted).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${folder}' does not exist`,
  });

  expect(headless.turns.map((run) => run.isKilled())).toStrictEqual([false]);
  expect(session.mode).toBe('headless');
});

test("it keeps the headless run of a session whose adopt is refused for a plugin folder the agent's config sets that is gone", async () => {
  const headless = buildStubHeadlessTurns();
  const plugins = createTempDir('atc-handoff-plugins-');
  const folder = join(plugins.path, 'shared');

  mkdirSync(folder);

  const ctx = await setupTest({
    startProcess: headless.startProcess,
    adapter: {
      ...buildStubHarnessAdapter(),
      headless: headless.headless,
      profile: buildMockAgentProfile({ pluginDirs: [folder] }),
    },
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
  ctx.startTurn(session.id, 'keep going');

  rmSync(folder, { recursive: true });

  const adopted = ctx.handoff.adoptSession(session.id, 80, 24, null);

  await expect(adopted).rejects.toMatchObject({
    code: 'bad_args',
    message: `plugin folder '${folder}' does not exist`,
  });

  expect(headless.turns.map((run) => run.isKilled())).toStrictEqual([false]);
  expect(session.mode).toBe('headless');
});

test('it keeps the terminal of a session whose eject is refused for a plugin folder that is gone', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const folder = join(ctx.directory, 'plugins', 'band');

  mkdirSync(folder, { recursive: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    overrides: { pluginDirs: [folder] },
  });

  rmSync(folder, { recursive: true });

  await expect(ctx.handoff.yankSession(session.id, 'keep going')).rejects.toThrow(
    expect.objectContaining({
      code: 'bad_args',
      message: `plugin folder '${folder}' does not exist`,
    }),
  );

  expect(session.mode).toBe('pty');
  expect(session.pty).not.toBeNull();
});

test('it starts the handoff turn only once the terminal exits, even after the exit wait has run past', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');

  ctx.clock.advance(4000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([4000]);
  });

  const startedBeforeExit = ctx.readStarted();

  terminal.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(ctx.readStarted()).toHaveLength(1);
  });

  expect({ startedBeforeExit, started: ctx.readStarted() }).toStrictEqual({
    startedBeforeExit: [],
    started: [[1, 'finish the review']],
  });
});

test('it force-kills an ejected terminal that outlasts the exit wait, and starts the handoff turn once it exits', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  const killForced = spyOn(terminal, 'killForced');

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');

  ctx.clock.advance(4000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([4000]);
  });

  terminal.emitExit({ exitCode: 137 });

  await waitFor(() => {
    expect(ctx.readStarted()).toHaveLength(1);
  });

  expect({
    forcedKills: killForced.mock.calls.length,
    started: ctx.readStarted(),
  }).toStrictEqual({
    forcedKills: 1,
    started: [[1, 'finish the review']],
  });
});

test('it fails the handoff of a session whose terminal survives the forced kill, and ends its stored turn', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');
  await ctx.turns.addTurn(session.id, 'then this', null);

  ctx.clock.advance(4000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([4000]);
  });

  ctx.clock.advance(4000);

  const handoffTurn = await waitFor(async () => {
    const turn = await ctx.store.readTurn(session.id, 1);

    expect(turn?.state).toBe('ended');

    return turn;
  });

  const unresumed: TurnEnd = {
    kind: 'failed',
    reason: 'process_lost',
    detail: 'the terminal process did not exit, so the session was not resumed',
    usage: null,
  };

  expect({
    state: session.state,
    message: session.lastMsg,
    ended: ctx.readEnded(),
    started: ctx.readStarted(),
    handoffTurn,
  }).toStrictEqual({
    state: 'error',
    message: 'eject failed: the terminal process did not exit, so the session was not resumed',
    ended: [
      [1, unresumed],
      [2, unresumed],
    ],
    started: [],
    handoffTurn: { number: 1, state: 'ended', end: unresumed },
  });
});

test('it starts a turn submitted after a terminal survives its forced kill only once that terminal exits', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');

  ctx.clock.advance(4000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([4000]);
  });

  ctx.clock.advance(4000);

  await waitFor(() => {
    expect(session.state).toBe('error');
  });

  await ctx.turns.addTurn(session.id, 'start over', null);

  const startedBeforeExit = ctx.readStarted();

  terminal.emitExit({ exitCode: 137 });

  await waitFor(() => {
    expect(ctx.readStarted()).toHaveLength(1);
  });

  expect({ startedBeforeExit, started: ctx.readStarted() }).toStrictEqual({
    startedBeforeExit: [],
    started: [[2, 'start over']],
  });
});

test('it rejects the eject and fails the handoff of a session whose handoff turn cannot be stored', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  ctx.db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review');

  await expect(ejected).rejects.toThrow('database or disk is full');

  terminal.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(terminal.readExit()).not.toBeNull();
  });

  expect({
    mode: session.mode,
    state: session.state,
    message: session.lastMsg,
    ended: ctx.readEnded(),
    started: ctx.readStarted(),
    queued: ctx.runtimes.get(session.id)?.queuedTurns,
  }).toStrictEqual({
    mode: 'headless',
    state: 'error',
    message: 'eject failed: the eject could not store its turn, so the session was not resumed',
    ended: [],
    started: [],
    queued: [],
  });
});

test('it starts no turn queued at the terminal before an eject whose handoff turn fails to store after the terminal exits', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  await ctx.turns.addTurn(session.id, 'run the linter', null);

  const handoffWrite = Promise.withResolvers<void>();
  const addTurn = ctx.store.addTurn.bind(ctx.store);

  spyOn(ctx.store, 'addTurn').mockImplementation(async (id, row) => {
    await handoffWrite.promise;

    return addTurn(id, row);
  });

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review');

  await waitFor(
    () => {
      expect(terminal.readExit()).not.toBeNull();
    },
    { timeoutMs: 2000 },
  );

  ctx.db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  handoffWrite.resolve();

  await expect(ejected).rejects.toThrow('database or disk is full');

  await waitFor(() => {
    expect(ctx.readEnded()).toHaveLength(1);
  });

  expect({
    started: ctx.readStarted(),
    ended: ctx.readEnded(),
    state: session.state,
  }).toStrictEqual({
    started: [],
    ended: [
      [
        1,
        {
          kind: 'failed',
          reason: 'process_lost',
          detail: 'the eject could not store its turn, so the session was not resumed',
          usage: null,
        },
      ],
    ],
    state: 'error',
  });
});

test('it ends the handoff turn as stopped and starts none for an adopt after the terminal exits, while the turn is not stored yet', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  const handoffWrite = Promise.withResolvers<void>();
  const addTurn = ctx.store.addTurn.bind(ctx.store);

  spyOn(ctx.store, 'addTurn').mockImplementation(async (id, row) => {
    await handoffWrite.promise;

    return addTurn(id, row);
  });

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review');

  await waitFor(
    () => {
      expect(terminal.readExit()).not.toBeNull();
    },
    { timeoutMs: 2000 },
  );

  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  handoffWrite.resolve();

  const stored = await waitFor(async () => {
    const turn = await ctx.store.readTurn(session.id, 1);

    expect(turn?.state).toBe('ended');

    return turn;
  });

  expect({
    ejected: await ejected,
    adopted: await adopted,
    stored,
    started: ctx.readStarted(),
    mode: session.mode,
  }).toStrictEqual({
    ejected: { turn: 1 },
    adopted: 'ok',
    stored: {
      number: 1,
      state: 'ended',
      end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
    },
    started: [],
    mode: 'pty',
  });
});

test('it ends the handoff turn as stopped once it is stored, for an adopt before the terminal exits', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  const handoffWrite = Promise.withResolvers<void>();
  const addTurn = ctx.store.addTurn.bind(ctx.store);

  spyOn(ctx.store, 'addTurn').mockImplementation(async (id, row) => {
    await handoffWrite.promise;

    return addTurn(id, row);
  });

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review');
  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  handoffWrite.resolve();

  const stored = await waitFor(async () => {
    const turn = await ctx.store.readTurn(session.id, 1);

    expect(turn?.state).toBe('ended');

    return turn;
  });

  terminal.emitExit({ exitCode: 0 });

  expect({
    ejected: await ejected,
    adopted: await adopted,
    stored,
    started: ctx.readStarted(),
  }).toStrictEqual({
    ejected: { turn: 1 },
    adopted: 'ok',
    stored: {
      number: 1,
      state: 'ended',
      end: { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
    },
    started: [],
  });
});

test('it adopts a session whose ejected terminal has exited while the handoff turn is still not stored, without waiting for the write', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  const stalledWrite = Promise.withResolvers<void>();
  const addTurn = ctx.store.addTurn.bind(ctx.store);

  spyOn(ctx.store, 'addTurn').mockImplementation(async (id, row) => {
    await stalledWrite.promise;

    return addTurn(id, row);
  });

  registerTestCleanup(() => {
    stalledWrite.resolve();
  });

  ignoreRejection(ctx.handoff.yankSession(session.id, 'finish the review'), 'the write never ends');

  await waitFor(
    () => {
      expect(terminal.readExit()).not.toBeNull();
    },
    { timeoutMs: 2000 },
  );

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, null);

  expect({ adopted, mode: session.mode, started: ctx.readStarted() }).toStrictEqual({
    adopted: 'ok',
    mode: 'pty',
    started: [],
  });
});

test('it refuses an adopt at once when the ejected terminal survives its forced kill, while the handoff turn is not stored yet', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  const stalledWrite = Promise.withResolvers<void>();
  const addTurn = ctx.store.addTurn.bind(ctx.store);

  spyOn(ctx.store, 'addTurn').mockImplementation(async (id, row) => {
    await stalledWrite.promise;

    return addTurn(id, row);
  });

  registerTestCleanup(() => {
    stalledWrite.resolve();
  });

  ignoreRejection(ctx.handoff.yankSession(session.id, 'finish the review'), 'the write never ends');

  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  ctx.clock.advance(4000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([4000]);
  });

  ctx.clock.advance(4000);

  await expect(adopted).rejects.toMatchObject({ code: 'target_unavailable' });
});

test('it keeps the state an adopt left when a canceled handoff turn then fails to store', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  const handoffWrite = Promise.withResolvers<void>();
  const addTurn = ctx.store.addTurn.bind(ctx.store);

  spyOn(ctx.store, 'addTurn').mockImplementation(async (id, row) => {
    await handoffWrite.promise;

    return addTurn(id, row);
  });

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review');
  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  ctx.db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  handoffWrite.resolve();

  await expect(ejected).rejects.toThrow('database or disk is full');

  terminal.emitExit({ exitCode: 0 });

  expect({
    adopted: await adopted,
    mode: session.mode,
    failedMessage: session.lastMsg.includes('eject failed'),
    ended: ctx.readEnded(),
    started: ctx.readStarted(),
  }).toStrictEqual({
    adopted: 'ok',
    mode: 'pty',
    failedMessage: false,
    ended: [],
    started: [],
  });
});

test('it ends the handoff turn as stopped and starts none for a session disposed while it waits for the terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;
  const runtime = ctx.runtimes.get(session.id);

  invariant(terminal);
  invariant(runtime);

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');

  runtime.dispose();
  terminal.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(ctx.readEnded()).toHaveLength(1);
  });

  expect({ ended: ctx.readEnded(), started: ctx.readStarted() }).toStrictEqual({
    ended: [
      [1, { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null }],
    ],
    started: [],
  });
});

test('it starts a turn submitted after an ejected session is stopped only once its terminal exits', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;
  const runtime = ctx.runtimes.get(session.id);

  invariant(terminal);
  invariant(runtime);

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');

  runtime.cancelEject?.();

  await ctx.turns.addTurn(session.id, 'start over', null);

  const startedBeforeExit = ctx.readStarted();

  terminal.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(ctx.readStarted()).toHaveLength(1);
  });

  expect({
    startedBeforeExit,
    started: ctx.readStarted(),
    ended: ctx.readEnded(),
  }).toStrictEqual({
    startedBeforeExit: [],
    started: [[2, 'start over']],
    ended: [
      [1, { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null }],
    ],
  });
});

test('it adopts an ejecting session only once its terminal exits, and drops the handoff turn', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');

  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  await waitFor(() => {
    expect(ctx.readEnded()).toHaveLength(1);
  });

  const harnessesBeforeExit = ctx.provider.harnesses.length;

  terminal.emitExit({ exitCode: 0 });

  expect({
    adopted: await adopted,
    harnessesBeforeExit,
    harnesses: ctx.provider.harnesses.length,
    ended: ctx.readEnded(),
    started: ctx.readStarted(),
  }).toStrictEqual({
    adopted: 'ok',
    harnessesBeforeExit: 1,
    harnesses: 2,
    ended: [
      [1, { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null }],
    ],
    started: [],
  });
});

test('it refuses to adopt an ejecting session whose terminal survives the forced kill, and starts no terminal', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [terminal] = ctx.provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  await ctx.handoff.yankSession(session.id, 'finish the review');

  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  ctx.clock.advance(4000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([4000]);
  });

  ctx.clock.advance(4000);

  await expect(adopted).rejects.toMatchObject({ code: 'target_unavailable' });

  expect(ctx.provider.harnesses).toHaveLength(1);
});

test("it reads an eject's handoff turn through session.get as ended process_lost once the terminal survives its forced kill", async () => {
  const clock = buildStubClock(1_000_000);
  const provider = buildStubMemoryProvider({ kind: 'local-pty', clock });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: { ...buildStubHarnessAdapter(), headless: buildStubHeadlessTurns().headless },
      targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const [terminal] = provider.harnesses;

  invariant(terminal);

  terminal.holdExit();

  const ejected = await daemon.client.sendRequest('session.eject', {
    session: id,
    prompt: 'finish the review',
  });

  clock.advance(4000);

  await waitFor(() => {
    expect(clock.collectPending()).toContain(4000);
  });

  clock.advance(4000);

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: id, turn: 1 });

    expect(read).toMatchObject({ turn: { state: 'ended' } });
  });

  const read = await daemon.client.sendRequest('session.get', { session: id, turn: 1 });

  expect({ ejected, turn: getRecord(read, 'turn') }).toStrictEqual({
    ejected: { turn: 1 },
    turn: {
      number: 1,
      state: 'ended',
      end: {
        kind: 'failed',
        reason: 'process_lost',
        detail: 'the terminal process did not exit, so the session was not resumed',
        usage: null,
      },
    },
  });
});
