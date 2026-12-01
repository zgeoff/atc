import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { AgentAdapter, HeadlessRunner } from '@atc/plugin-api';
import { createStateStore } from '@atc/store';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { seedReadyMaterialization } from '@atc/store/test-utils/seed-ready-materialization';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildTargetAccessFromGrants } from '../auth/build-target-access-from-grants';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionHandoff } from './create-session-handoff';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';

interface SetupTestConfig {
  readonly adapter: AgentAdapter;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-session-handoff-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await createStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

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

  const startHeadlessTurn = mock<(sessionID: SessionID, prompt: string) => boolean>(() => true);
  const scheduleResize = mock<(sessionID: SessionID) => void>();

  const handoff = createSessionHandoff({
    manager,
    findRuntime: (id) => runtimes.get(id),
    ejectSettleMs: 4000,
    scheduleEjectSettle: clock.schedule,
    startHeadlessTurn,
    scheduleResize,
  });

  return {
    directory: temporaryDirectory.path,
    store,
    clock,
    provider,
    manager,
    runtimes,
    startHeadlessTurn,
    scheduleResize,
    handoff,
  };
}

test('it ends the terminal of an ejected session and starts its turn once the eject settles', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), headlessRunner: mock<HeadlessRunner>() },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review');

  ctx.clock.advance(4000);

  expect(ejected).toBe('ok');
  expect(session.mode).toBe('headless');

  await waitFor(() => {
    expect(ctx.startHeadlessTurn).toHaveBeenCalledExactlyOnceWith(session.id, 'finish the review');
  });
});

test('it refuses to eject a session whose agent runs no headless turns', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  expect(ctx.handoff.yankSession(session.id, 'finish the review')).toBe('unsupported');
});

test('it refuses to eject a session whose conversation its agent cannot resume', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      headlessRunner: mock<HeadlessRunner>(),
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

  const ejected = ctx.handoff.yankSession(session.id, 'finish the review');

  expect(ejected).toBe('no_transcript');
  expect(session.mode).toBe('pty');
});

test('it refuses to eject a session the manager does not hold', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  expect(ctx.handoff.yankSession(toSessionID('s-gone'), 'finish the review')).toBe('missing');
});

test('it starts a terminal that resumes an ended session and sizes it for its clients', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(session.pty).toBeNull();
  });

  const adopted = await ctx.handoff.adoptSession(session.id, 100, 30, null);

  expect(adopted).toBe('ok');
  expect(ctx.provider.harnesses).toHaveLength(2);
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
  });

  session.agentSessionID = toAgentSessionID('a-1');

  ctx.manager.yankHeadless(session.id);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  const stop = mock<() => void>();

  runtime.headlessRun = { stop };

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
  });

  session.agentSessionID = toAgentSessionID('a-1');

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

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(session.pty).toBeNull();
  });

  const workspace = {
    repoURL: 'file:///src',
    sha: 'a'.repeat(40),
    ref: 'main',
    materializedAt: 1,
  };

  session.workspace = workspace;

  const recorded = await seedReadyMaterialization(
    { store: ctx.store, clock: ctx.clock },
    { sessionID: session.id, target: 'local', directory: ctx.directory, sourceKind: 'path' },
  );

  isBrokered = true;

  const adopted = ctx.handoff.adoptSession(session.id, 100, 30, null);

  expect(adopted).rejects.toMatchObject({ code: 'auth_target_unsupported' });

  await adopted.catch(() => null);

  const stored = await ctx.store.readMaterialization(session.id);

  expect(ctx.provider.harnesses).toHaveLength(1);
  expect(session.workspace).toStrictEqual(workspace);
  expect(stored).toStrictEqual(recorded);
});
