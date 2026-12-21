import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { HostState } from '@atc/plugin-api';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import type { SessionID, SessionLifecycle } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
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

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const headless = buildStubHeadlessTurns();
  const clock = buildStubClock(0);
  const hostReads: string[] = [];
  const readSignals: AbortSignal[] = [];
  const published: { state: string; vm: SessionLifecycle['vm'] }[] = [];
  let changes = 0;
  let hostState: Promise<HostState> = Promise.resolve('awake');

  const provider = buildStubMemoryProvider({
    kind: 'vm',
    remote: true,
    capabilities: { suspend: true, destroy: true },
    guest: { directory: join(temporaryDirectory.path, 'guest'), atc: null },
    startProcess: headless.startProcess,
    readHostState: (host, signal) => {
      hostReads.push(host);
      readSignals.push(signal);

      // A provider ends an aborted read at once, as a real provider's request does.
      return Promise.race([
        hostState,
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('the read was aborted'));
          });
        }),
      ]);
    },
  });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [{ ...buildStubHarnessAdapter(), headless: headless.headless }],
    targets: [buildMockExecutionTarget({ id: 'vm', identity: 'vm:test', provider })],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'state') {
          published.push({ state: session.state, vm: session.vm });
        }
      },
      onChange: () => {
        changes += 1;
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const recorder = buildStubLog();

  manager.log = recorder.log;

  const failingHosts = new Set<string>();

  return {
    manager,
    clock,
    hostReads,
    published,
    countChanges: () => changes,
    logged: recorder.lines,
    setHostState: (state: HostState | Error) => {
      hostState = state instanceof Error ? Promise.reject(state) : Promise.resolve(state);
    },
    holdHostState: () => {
      const held = Promise.withResolvers<HostState>();

      hostState = held.promise;

      return held;
    },
    readSignals,
    runReads: (signal: AbortSignal = new AbortController().signal) =>
      runHostStateReads(manager, { clock, signal, failingHosts }),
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

test("it publishes a sleeping host to the fleet's listeners, with the session's state unchanged", async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  ctx.manager.updateSurfaceState(session.id, 'done', 'headless turn done');
  ctx.setHostState('asleep');

  const publishedBefore = ctx.published.length;
  const changesBefore = ctx.countChanges();

  await ctx.runReads();

  expect({
    published: ctx.published.slice(publishedBefore),
    changes: ctx.countChanges() - changesBefore,
  }).toStrictEqual({ published: [{ state: 'done', vm: 'asleep' }], changes: 1 });
});

test('it reads the host of a headless session through its provider', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  await ctx.runReads();

  expect(ctx.hostReads).toStrictEqual([session.hostKey]);
});

test('it reads no host of a restored terminal session that lists as headless', async () => {
  const ctx = await setupTest();

  ctx.manager.sessions.push(
    buildMockSession({
      mode: 'headless',
      target: 'vm',
      targetIdentity: 'vm:test',
      suspended: true,
      vm: 'asleep',
    }),
  );

  await ctx.runReads();

  expect(ctx.hostReads).toStrictEqual([]);
});

test('it reads no host of a session whose target changed since the session started on it', async () => {
  const ctx = await setupTest();

  ctx.manager.sessions.push(
    buildMockSession({
      mode: 'headless',
      keptHeadless: true,
      target: 'vm',
      targetIdentity: 'vm:before',
    }),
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

test('it logs the first failed read of a host whose state was already unknown, and no repeat', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  ctx.manager.updateHeadlessLifecycle(session.id, { vm: 'unknown' });
  ctx.setHostState(new Error('host service unreachable'));

  await ctx.runReads();
  await ctx.runReads();

  expect(ctx.logged.filter((line) => line.includes('host service unreachable'))).toHaveLength(1);
});

test('it reports the host as unknown when its read outlives the time it gets, and logs it', async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  ctx.holdHostState();

  const reading = ctx.runReads();

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
  });

  ctx.clock.advance(10_000);

  await reading;

  expect({
    vm: ctx.readLifecycle(session.id)?.lifecycle.vm,
    aborted: ctx.readSignals.map((signal) => signal.aborted),
    logged: ctx.logged,
  }).toStrictEqual({
    vm: 'unknown',
    aborted: [true],
    logged: expect.arrayContaining([expect.stringContaining('longer than 10000 ms')]),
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
      keptHeadless: true,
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

test("it aborts the provider's read when the daemon stops, settles once the read has, and publishes nothing", async () => {
  const ctx = await setupTest();
  const session = await ctx.spawnHeadless();

  const stopped = new AbortController();

  ctx.holdHostState();

  const reading = ctx.runReads(stopped.signal);

  stopped.abort();

  await reading;

  expect({
    vm: ctx.readLifecycle(session.id)?.lifecycle.vm,
    aborted: ctx.readSignals.map((signal) => signal.aborted),
  }).toStrictEqual({ vm: 'awake', aborted: [true] });
});
