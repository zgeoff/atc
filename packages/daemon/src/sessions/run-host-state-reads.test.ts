import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { HostState } from '@atc/plugin-api';
import { createStateStore } from '@atc/store';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionManager } from './create-session-manager';
import { runHostStateReads } from './run-host-state-reads';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-run-host-state-reads-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await createStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const headless = buildStubHeadlessTurns();
  const hostReads: string[] = [];
  let hostState: Promise<HostState> = Promise.resolve('awake');

  const provider = buildStubMemoryProvider({
    kind: 'vm',
    remote: true,
    capabilities: { suspend: true, destroy: true },
    guest: { directory: join(temporaryDirectory.path, 'guest'), atc: null },
    startProcess: headless.startProcess,
    readHostState: (host) => {
      hostReads.push(host);

      return hostState;
    },
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [{ ...buildStubHarnessAdapter(), headless: headless.headless }],
    targets: [buildMockExecutionTarget({ id: 'vm', identity: 'vm:test', provider })],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const recorder = buildStubLog();

  manager.log = recorder.log;

  return {
    manager,
    hostReads,
    logged: recorder.lines,
    setHostState: (state: HostState | Error) => {
      hostState = state instanceof Error ? Promise.reject(state) : Promise.resolve(state);
    },
    holdHostState: () => {
      const held = Promise.withResolvers<HostState>();

      hostState = held.promise;

      return held;
    },
    runReads: () => runHostStateReads(manager, { isStopped: () => false }),
    spawnHeadless: () =>
      manager.spawn({
        cwd: temporaryDirectory.path,
        name: 'worker',
        prompt: '',
        cols: 80,
        rows: 24,
        mode: 'headless',
        target: 'vm',
      }),
    readLifecycle: (id: SessionID) => {
      const descriptor = manager.collectDescriptors().find((x) => x.id === id);

      return descriptor === undefined
        ? null
        : { state: descriptor.state, alive: descriptor.alive, lifecycle: descriptor.lifecycle };
    },
  };
}

test('it reports a headless session whose host sleeps between turns as asleep, with an exited harness', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  ctx.manager.updateSurfaceState(session.id, 'done', 'headless turn done');
  ctx.setHostState('asleep');

  await ctx.runReads();

  expect(ctx.readLifecycle(session.id)).toStrictEqual({
    state: 'done',
    alive: false,
    lifecycle: {
      desired: 'run',
      vm: 'asleep',
      harness: 'exited',
      attachment: 'local',
      endConfirmed: true,
    },
  });
});

test('it reads the host of a headless session through its provider', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  await ctx.runReads();

  expect(ctx.hostReads).toStrictEqual([session.hostKey]);
});

test('it reads no host of a session whose target changed since the session started on it', async () => {
  const ctx = await setupTest();

  ctx.manager.sessions.push(
    buildMockSession({ mode: 'headless', target: 'vm', targetIdentity: 'vm:before' }),
  );

  await ctx.runReads();

  expect(ctx.hostReads).toStrictEqual([]);
});

test('it reports the host as awake again once a read finds it awake', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  ctx.manager.updateHeadlessLifecycle(session.id, { vm: 'asleep' });
  ctx.setHostState('awake');

  await ctx.runReads();

  expect(ctx.readLifecycle(session.id)?.lifecycle.vm).toBe('awake');
});

test('it reports the host as unknown when its read fails, and logs the failure', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  ctx.setHostState(new Error('host service unreachable'));

  await ctx.runReads();

  expect({
    vm: ctx.readLifecycle(session.id)?.lifecycle.vm,
    logged: ctx.logged,
  }).toStrictEqual({
    vm: 'unknown',
    logged: expect.arrayContaining([expect.stringContaining('host service unreachable')]),
  });
});

test('it reports the host as unknown when its read outlives the time it gets, and logs it', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  ctx.holdHostState();

  await runHostStateReads(ctx.manager, { isStopped: () => false, readTimeoutMs: 10 });

  expect({
    vm: ctx.readLifecycle(session.id)?.lifecycle.vm,
    logged: ctx.logged,
  }).toStrictEqual({
    vm: 'unknown',
    logged: expect.arrayContaining([expect.stringContaining('longer than 10 ms')]),
  });
});

test('it keeps the host state a turn reported while the read was out', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  const held = ctx.holdHostState();
  const reading = ctx.runReads();

  ctx.manager.updateHeadlessLifecycle(session.id, { vm: 'asleep' });
  held.resolve('awake');

  await reading;

  expect(ctx.readLifecycle(session.id)?.lifecycle.vm).toBe('asleep');
});

test('it keeps the host state of a session whose sibling started a turn on the host during the read', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  const held = ctx.holdHostState();
  const reading = ctx.runReads();

  ctx.manager.sessions.push(
    buildMockSession({
      mode: 'headless',
      turnRunning: true,
      target: 'vm',
      targetIdentity: 'vm:test',
      hostKey: session.hostKey,
    }),
  );

  held.resolve('asleep');

  await reading;

  expect(ctx.readLifecycle(session.id)?.lifecycle.vm).toBe('awake');
});

test('it publishes no read that ends after the daemon stopped', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  const held = ctx.holdHostState();
  let isStopped = false;
  const reading = runHostStateReads(ctx.manager, { isStopped: () => isStopped });

  isStopped = true;

  held.resolve('asleep');

  await reading;

  expect(ctx.readLifecycle(session.id)?.lifecycle.vm).toBe('awake');
});
