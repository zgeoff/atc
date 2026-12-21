import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { AgentAdapter } from '@atc/plugin-api';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import type { SessionID } from '@atcx/contract';
import { toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStatusRecord } from '../test-utils/build-status-record';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createScreenDetection } from './create-screen-detection';
import { createScreenModel } from './create-screen-model';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';

interface SetupTestConfig {
  readonly adapters: readonly AgentAdapter[];
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-screen-detection-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [...config.adapters],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
      onBoot: (session, cols, rows) => {
        const runtime = runtimes.get(session.id);

        if (runtime !== undefined) {
          runtime.screen ??= createScreenModel(cols, rows);
        }
      },
      onOutput: (session, data) => {
        runtimes.get(session.id)?.screen?.record(data);
        detection.scheduleDetect(session.id);
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const onDetectSkipped = mock<(sessionID: SessionID) => void>();

  const recordNeedsInput = mock<(sessionID: SessionID, message: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );

  const reapplyStatus = mock<(sessionID: SessionID) => void>();

  const detection = createScreenDetection({
    manager,
    clock,
    findRuntime: (id) => runtimes.get(id),
    recordNeedsInput,
    reapplyStatus,
    onDetectSkipped,
  });

  return {
    directory: temporaryDirectory.path,
    clock,
    provider,
    manager,
    runtimes,
    detection,
    onDetectSkipped,
    recordNeedsInput,
    reapplyStatus,
  };
}

test('it moves a session waiting at a prompt to blocked once its output goes quiet', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: {
          detectAttention: (screen) =>
            screen.trimEnd().endsWith('READY>') ? 'blocked' : 'working',
          untilAgentStart: false,
        },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('READY>');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(session.state).toBe('blocked');
  });

  expect(session.lastMsg).toBe('waiting at a prompt');
});

test('it records a needs-input event once for a wait the screen shows', async () => {
  const detectAttention = mock<(screen: string) => 'blocked' | 'working' | null>(() => 'blocked');

  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention, untilAgentStart: false },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Allow the edit?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(session.state).toBe('blocked');
  });

  harness.emitData(' (y/n)');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(detectAttention).toHaveBeenCalledTimes(2);
  });

  expect(ctx.recordNeedsInput).toHaveBeenCalledExactlyOnceWith(session.id, 'waiting at a prompt');
});

test('it writes the needs-input event again on the next judgment of the wait after a write fails', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'blocked', untilAgentStart: false },
      },
    ],
  });

  ctx.recordNeedsInput.mockResolvedValue(false);

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Allow the edit?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(ctx.runtimes.get(session.id)?.needsInputUnrecorded).toBeTrue();
  });

  harness.emitData(' (y/n)');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(ctx.recordNeedsInput).toHaveBeenCalledTimes(2);
  });

  expect(ctx.recordNeedsInput).toHaveBeenLastCalledWith(session.id, 'waiting at a prompt');
});

test('it leaves the screen unjudged once the agent has started, for a detector that judges until the start', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'blocked', untilAgentStart: true },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.startedAt = ctx.clock.now();

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Select a model');

  expect(ctx.clock.collectPending()).toBeEmpty();
});

test('it moves a session the screen flagged back to running when its agent starts', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'blocked', untilAgentStart: true },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Trust this folder?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(session.state).toBe('blocked');
  });

  ctx.detection.applyAgentStart(session.id);

  expect(session.state).toBe('working');
});

test('it leaves a blocked the screen never set when the agent starts', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'working', untilAgentStart: true },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.manager.updateAttention(session.id, 'blocked', 'Allow the edit?');
  ctx.detection.applyAgentStart(session.id);

  expect(session.state).toBe('blocked');
});

test('it moves a session back to running once its screen shows work', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'working', untilAgentStart: false },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.manager.updateAttention(session.id, 'blocked', 'Allow the edit?');

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('compiling');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(session.state).toBe('working');
  });

  expect(session.lastMsg).toBe('working');
});

test('it restarts the wait on each output', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'working', untilAgentStart: false },
      },
    ],
  });

  await ctx.manager.spawn({ cwd: ctx.directory, name: 'worker', prompt: '', cols: 80, rows: 24 });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('compiling');
  ctx.clock.advance(200);
  harness.emitData('linking');
  ctx.clock.advance(200);

  expect(ctx.clock.collectPending()).toStrictEqual([100]);
});

test('it skips the screen of a session whose agents have no screen detector', async () => {
  const ctx = await setupTest({ adapters: [buildStubHarnessAdapter()] });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('READY>');

  expect(ctx.onDetectSkipped).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(ctx.clock.collectPending()).toBeEmpty();
  expect(session.state).not.toBe('blocked');
});

test('it skips the screen of a session whose agent has no screen detector while another agent has one', async () => {
  const ctx = await setupTest({
    adapters: [
      buildStubHarnessAdapter(),
      {
        ...buildStubHarnessAdapter({ id: 'grok' }),
        screenDetector: { detectAttention: () => 'blocked', untilAgentStart: false },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('READY>');

  expect(ctx.onDetectSkipped).toHaveBeenCalledExactlyOnceWith(session.id);
  expect(ctx.clock.collectPending()).toBeEmpty();
  expect(session.state).not.toBe('blocked');
});

test('it moves a done session to blocked once its screen shows a menu', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'blocked', untilAgentStart: true },
      },
    ],
  });

  const restored = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-idle'),
      cwd: ctx.directory,
      target: 'local',
      targetIdentity: 'local-pty:test',
    }),
  );

  await ctx.manager.adoptTerminal(restored.id, 80, 24);

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Trust this folder?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect([restored.state, restored.lastMsg]).toStrictEqual(['blocked', 'waiting at a prompt']);
  });
});

test('it moves a done session the screen flagged back to done with its earlier message once the menu closes', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: {
          detectAttention: mock<() => 'blocked' | 'working'>(() => 'working').mockReturnValueOnce(
            'blocked',
          ),
          untilAgentStart: true,
        },
      },
    ],
  });

  const restored = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-idle'),
      cwd: ctx.directory,
      target: 'local',
      targetIdentity: 'local-pty:test',
    }),
  );

  await ctx.manager.adoptTerminal(restored.id, 80, 24);

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Trust this folder?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(restored.state).toBe('blocked');
  });

  harness.emitData('\r\ntrusted');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect([restored.state, restored.lastMsg]).toStrictEqual(['done', 'revived']);
  });
});

test('it moves a done session the screen flagged back to done when its agent starts', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'blocked', untilAgentStart: true },
      },
    ],
  });

  const restored = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID: toSessionID('s-idle'),
      cwd: ctx.directory,
      target: 'local',
      targetIdentity: 'local-pty:test',
    }),
  );

  await ctx.manager.adoptTerminal(restored.id, 80, 24);

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Trust this folder?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(restored.state).toBe('blocked');
  });

  ctx.detection.applyAgentStart(restored.id);

  expect([restored.state, restored.lastMsg]).toStrictEqual(['done', 'revived']);
});

test('it stops reading the screen of a session that reports its own status', async () => {
  const detectAttention = mock<(screen: string) => 'blocked' | 'working' | null>(() => 'blocked');

  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention, untilAgentStart: false },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  session.state = 'working';
  session.isStatusReporting = true;

  harness.emitData('Allow the edit?');
  ctx.clock.advance(300);

  expect([session.state, detectAttention.mock.calls.length]).toStrictEqual(['working', 0]);
});

test('it keeps reading the screen before the agent starts for a session that reports', async () => {
  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention: () => 'blocked', untilAgentStart: true },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  session.isStatusReporting = true;

  harness.emitData('Trust this folder?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(session.state).toBe('blocked');
  });
});

test('it hands a session that reports back to its root record once the start-up dialog closes', async () => {
  const detectAttention = mock<(screen: string) => 'blocked' | 'working' | null>();

  detectAttention.mockReturnValueOnce('blocked');
  detectAttention.mockReturnValueOnce('working');

  const ctx = await setupTest({
    adapters: [
      {
        ...buildStubHarnessAdapter(),
        screenDetector: { detectAttention, untilAgentStart: true },
      },
    ],
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;
  const runtime = ctx.runtimes.get(session.id);

  invariant(harness);
  invariant(runtime);

  session.isStatusReporting = true;

  runtime.statusRecords.set(buildStatusRecord({ state: 'idle' }));
  harness.emitData('Trust this folder?');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(session.state).toBe('blocked');
  });

  harness.emitData('Starting up');
  ctx.clock.advance(300);

  await waitFor(() => {
    expect(ctx.reapplyStatus).toHaveBeenCalledWith(session.id);
  });

  expect(session.state).toBe('blocked');
});
