import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildTargetIdentity } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import type { ExecutionTarget } from '../fleet/build-execution-targets';
import { createSessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionKiller } from './create-session-killer';
import { createSessionRegistry } from './create-session-registry';

interface SetupConfig {
  readonly targets: readonly ExecutionTarget[];
  readonly restarting?: readonly SessionID[];
}

async function setupTest(config: SetupConfig) {
  const temporaryDirectory = createTempDir('atc-session-killer-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const callbacks = {
    onEvent: mock<() => void>(),
    onProcessEnded: mock<() => void>(),
    onChange: mock<() => void>(),
    log: mock<() => void>(),
    findAuthBinder: () => null,
    findRecords: () => null,
  };

  const registry = createSessionRegistry({
    fallback: null,
    adapters: [],
    targets: config.targets,
    targetErrors: [],
    callbacks,
  });

  const fleet = createSessionFleetWriter({
    registry,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    callbacks,
  });

  const restarting = config.restarting ?? [];
  const stoppedRestarts: SessionID[] = [];

  const restarts = {
    stopRestart: (id: SessionID) => {
      const waiting = restarting.includes(id);

      if (waiting) {
        stoppedRestarts.push(id);
      }

      return Promise.resolve(waiting);
    },
  };

  const killer = createSessionKiller({
    registry,
    fleet,
    callbacks,
    restarts,
    sleeper: { trySleep: () => Promise.resolve() },
    readExitWaitMs: () => 1000,
  });

  return { store, registry, killer, callbacks, stoppedRestarts };
}

test('it kills a live sub-session along with its parent', async () => {
  const local = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      }),
    ],
  });

  const parent = buildMockSession({
    id: toSessionID('s-parent'),
    name: 'wrangler',
    state: 'working',
    pty: local.spawnHarness({
      session: 's-parent',
      host: 's-parent',
      bin: 'claude',
      args: [],
      cwd: '/work/proj',
      env: {},
      cols: 80,
      rows: 24,
    }),
  });

  const child = buildMockSession({
    id: toSessionID('s-child'),
    name: 'worker',
    state: 'working',
    parent: toSessionID('s-parent'),
    pty: local.spawnHarness({
      session: 's-child',
      host: 's-child',
      bin: 'claude',
      args: [],
      cwd: '/work/proj',
      env: {},
      cols: 80,
      rows: 24,
    }),
  });

  ctx.registry.sessions.push(parent, child);

  await ctx.killer.kill(parent.id);

  expect(parent.state).toBe('exited');
  expect(child.state).toBe('exited');
});

test('it stops the revive of a sub-session that waits on its outdated harness along with its parent', async () => {
  const local = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      }),
    ],
    restarting: [toSessionID('s-r-parent'), toSessionID('s-r-child')],
  });

  const parent = buildMockSession({
    id: toSessionID('s-r-parent'),
    name: 'wrangler',
    state: 'working',
    pty: null,
  });

  const child = buildMockSession({
    id: toSessionID('s-r-child'),
    name: 'worker',
    state: 'working',
    parent: toSessionID('s-r-parent'),
    pty: null,
  });

  ctx.registry.sessions.push(parent, child);

  const outcome = await ctx.killer.kill(parent.id, true);

  expect(outcome).toBe('stopped');
  expect(ctx.stoppedRestarts).toStrictEqual([parent.id, child.id]);
});

test('it forgets a dead parent with its dead sub-sessions and promotes the live ones', async () => {
  const local = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      }),
    ],
  });

  const parent = buildMockSession({ id: toSessionID('s-c-parent'), name: 'wrangler', pty: null });

  const dead = buildMockSession({
    id: toSessionID('s-c-dead'),
    name: 'dead worker',
    parent: toSessionID('s-c-parent'),
    pty: null,
  });

  const live = buildMockSession({
    id: toSessionID('s-c-live'),
    name: 'live worker',
    state: 'working',
    parent: toSessionID('s-c-parent'),
    pty: local.spawnHarness({
      session: 's-c-live',
      host: 's-c-live',
      bin: 'claude',
      args: [],
      cwd: '/work/proj',
      env: {},
      cols: 80,
      rows: 24,
    }),
  });

  ctx.registry.sessions.push(parent, dead, live);

  await ctx.killer.kill(parent.id);

  expect(
    ctx.registry.sessions.map((session) => ({ id: session.id, parent: session.parent })),
  ).toStrictEqual([{ id: live.id, parent: null }]);
});

test('it keeps an exited sub-session on a host-destroying target when a second kill forgets its dead local parent', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({
          capabilities: { suspend: true, destroy: true },
          remote: true,
        }),
      }),
    ],
  });

  const parent = buildMockSession({
    id: toSessionID('s-parent'),
    name: 'wrangler',
    target: 'local',
    pty: null,
  });

  const remote = buildMockSession({
    id: toSessionID('s-remote'),
    name: 'remote worker',
    parent: toSessionID('s-parent'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    pty: null,
  });

  ctx.registry.sessions.push(parent, remote);

  await ctx.killer.kill(toSessionID('s-parent'));

  expect(
    ctx.registry.sessions.map((session) => ({ id: session.id, parent: session.parent })),
  ).toStrictEqual([{ id: remote.id, parent: null }]);
});

test("it forgets a headless session whose parent's host sleeps between its turns", async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({
          capabilities: { suspend: true, destroy: true },
          remote: true,
        }),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-parent'),
      name: 'wrangler',
      mode: 'headless',
      keptHeadless: true,
      target: 'box',
      targetIdentity: 'remote-vm:test',
      vm: 'asleep',
    }),
    buildMockSession({
      id: toSessionID('s-guest'),
      name: 'guest',
      mode: 'headless',
      keptHeadless: true,
      parent: toSessionID('s-parent'),
      hostKey: toSessionID('s-parent'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      vm: 'asleep',
    }),
  );

  await ctx.killer.forget(toSessionID('s-guest'));

  expect(ctx.registry.sessions.map((session) => session.id)).toStrictEqual([
    toSessionID('s-parent'),
  ]);
});

test("it refuses to forget a restored terminal session suspended inside its parent's sleeping host", async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({
          capabilities: { suspend: true, destroy: true },
          remote: true,
        }),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-parent'),
      name: 'wrangler',
      mode: 'headless',
      target: 'box',
      targetIdentity: 'remote-vm:test',
      suspended: true,
      vm: 'asleep',
    }),
    buildMockSession({
      id: toSessionID('s-guest'),
      name: 'guest',
      mode: 'headless',
      parent: toSessionID('s-parent'),
      hostKey: toSessionID('s-parent'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      suspended: true,
      vm: 'asleep',
    }),
  );

  const forgotten = ctx.killer.forget(toSessionID('s-guest'));

  await expect(forgotten).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'host_asleep', host: 's-parent' },
  });
});

test("it refuses to forget a session kept asleep inside its parent's host and keeps its record", async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({
          capabilities: { suspend: true, destroy: true },
          remote: true,
        }),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-parent'),
      name: 'wrangler',
      target: 'box',
      targetIdentity: 'remote-vm:test',
      desired: 'sleep',
      vm: 'asleep',
      pty: null,
    }),
    buildMockSession({
      id: toSessionID('s-guest'),
      name: 'guest',
      parent: toSessionID('s-parent'),
      hostKey: toSessionID('s-parent'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      desired: 'sleep',
      vm: 'asleep',
      pty: null,
    }),
  );

  const forgotten = ctx.killer.forget(toSessionID('s-guest'));

  await expect(forgotten).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'host_asleep', host: 's-parent' },
  });

  expect(ctx.registry.sessions.map((session) => session.id)).toStrictEqual([
    toSessionID('s-parent'),
    toSessionID('s-guest'),
  ]);
});

test("it forgets an exited session on its parent's host while that host is not asleep", async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({
          capabilities: { suspend: true, destroy: true },
          remote: true,
        }),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-parent'),
      name: 'wrangler',
      target: 'box',
      targetIdentity: 'remote-vm:test',
      vm: 'unknown',
      pty: null,
    }),
    buildMockSession({
      id: toSessionID('s-guest'),
      name: 'guest',
      parent: toSessionID('s-parent'),
      hostKey: toSessionID('s-parent'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      vm: 'unknown',
      pty: null,
    }),
  );

  const destroyed = await ctx.killer.forget(toSessionID('s-guest'));

  expect(destroyed).toBeFalse();

  expect(ctx.registry.sessions.map((session) => session.id)).toStrictEqual([
    toSessionID('s-parent'),
  ]);
});

test('it puts the host of a killed host owner to sleep and marks each session on it asleep', async () => {
  const box = buildStubMemoryProvider({
    capabilities: { suspend: true, destroy: true },
    remote: true,
  });

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: box,
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-owner'),
      name: 'wrangler',
      state: 'working',
      target: 'box',
      targetIdentity: 'remote-vm:test',
      vm: 'awake',
      attachment: 'attached',
      pty: box.spawnHarness({
        session: 's-owner',
        host: 's-owner',
        bin: 'claude',
        args: [],
        cwd: '/work/proj',
        env: {},
        cols: 80,
        rows: 24,
      }),
    }),
    buildMockSession({
      id: toSessionID('s-guest'),
      name: 'guest',
      state: 'working',
      parent: toSessionID('s-owner'),
      hostKey: toSessionID('s-owner'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      vm: 'awake',
      attachment: 'attached',
      pty: box.spawnHarness({
        session: 's-guest',
        host: 's-owner',
        bin: 'claude',
        args: [],
        cwd: '/work/proj',
        env: {},
        cols: 80,
        rows: 24,
      }),
    }),
  );

  const outcome = await ctx.killer.kill(toSessionID('s-owner'));

  expect(outcome).toBe('stopped');
  expect(box.suspended).toStrictEqual(['s-owner']);

  expect(
    ctx.registry.sessions.map((session) => ({
      id: session.id,
      pty: session.pty,
      state: session.state,
      lastMsg: session.lastMsg,
      vm: session.vm,
      desired: session.desired,
      attachment: session.attachment,
      suspended: session.suspended,
    })),
  ).toStrictEqual([
    {
      id: toSessionID('s-owner'),
      pty: null,
      state: 'exited',
      lastMsg: 'asleep',
      vm: 'asleep',
      desired: 'sleep',
      attachment: 'detached',
      suspended: true,
    },
    {
      id: toSessionID('s-guest'),
      pty: null,
      state: 'exited',
      lastMsg: 'asleep',
      vm: 'asleep',
      desired: 'sleep',
      attachment: 'detached',
      suspended: true,
    },
  ]);
});

test('it refuses to kill a dead session on a target that destroys its host without confirmation', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({
          capabilities: { suspend: true, destroy: true },
          remote: true,
        }),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-dead'),
      name: 'dead',
      target: 'box',
      targetIdentity: 'remote-vm:test',
      pty: null,
    }),
  );

  const killed = ctx.killer.kill(toSessionID('s-dead'));

  await expect(killed).rejects.toMatchObject({
    code: 'confirmation_required',
    data: { session: 's-dead' },
  });

  expect(ctx.registry.sessions.map((session) => session.id)).toStrictEqual([toSessionID('s-dead')]);
});

test('it destroys the host of a forgotten host owner and removes every session on that host', async () => {
  const box = buildStubMemoryProvider({
    capabilities: { suspend: true, destroy: true },
    remote: true,
  });

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
      buildMockExecutionTarget({
        id: 'box',
        kind: 'remote-vm',
        identity: 'remote-vm:test',
        provider: box,
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-owner'),
      name: 'wrangler',
      target: 'box',
      targetIdentity: 'remote-vm:test',
      pty: null,
    }),
    buildMockSession({
      id: toSessionID('s-guest'),
      name: 'guest',
      hostKey: toSessionID('s-owner'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      pty: null,
    }),
    buildMockSession({ id: toSessionID('s-other'), name: 'bystander', target: 'local', pty: null }),
  );

  const destroyed = await ctx.killer.forget(toSessionID('s-owner'));

  expect(destroyed).toBeTrue();
  expect(box.destroyed).toStrictEqual(['s-owner']);

  expect(ctx.registry.sessions.map((session) => session.id)).toStrictEqual([
    toSessionID('s-other'),
  ]);
});

test('it still waits on a harness a second kill ended while an earlier probe waited on the first', async () => {
  const local = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      }),
    ],
  });

  const spec = {
    session: 's-worker',
    host: 's-worker',
    bin: 'claude',
    args: [],
    cwd: '/work/proj',
    env: {},
    cols: 80,
    rows: 24,
  };

  const session = buildMockSession({
    id: toSessionID('s-worker'),
    state: 'working',
    pty: local.spawnHarness(spec),
  });

  const [first] = local.harnesses;

  invariant(first !== undefined);

  ctx.registry.sessions.push(session);
  first.holdExit();

  await ctx.killer.kill(session.id, true);

  const probing = ctx.killer.probeHarnessEnded(session.id);

  await waitFor(() => {
    expect(first.hasExitWaiters()).toBeTrue();
  });

  session.pty = local.spawnHarness(spec);
  session.state = 'working';

  const [, second] = local.harnesses;

  invariant(second !== undefined);

  second.holdExit();

  await ctx.killer.kill(session.id, true);

  first.emitExit({ exitCode: 143 });

  const ended = await probing;

  expect(ended).toBeFalse();
});

test('it keeps a stopped session as ending while its process still runs after the harness reports an exit', async () => {
  const local = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      }),
    ],
  });

  const spawned = local.spawnHarness({
    session: 's-worker',
    host: 's-worker',
    bin: 'claude',
    args: [],
    cwd: '/work/proj',
    env: {},
    cols: 80,
    rows: 24,
  });

  const [stub] = local.harnesses;

  invariant(stub !== undefined);

  const waitForExit = mock(() => Promise.resolve(false));

  const session = buildMockSession({
    id: toSessionID('s-worker'),
    state: 'working',
    pty: { ...spawned, waitForExit, killForced: mock<() => void>() },
  });

  ctx.registry.sessions.push(session);
  stub.holdExit();

  await ctx.killer.kill(session.id, true);

  stub.emitExit({ exitCode: 0 });

  await waitFor(() => {
    expect(waitForExit).toHaveBeenCalledTimes(2);
  });

  await Promise.resolve();
  await Promise.resolve();

  expect(ctx.killer.hasEndingHarness(session.id)).toBeTrue();
});

test('it logs a force stop that fails after the harness reports an exit', async () => {
  const local = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: local,
      }),
    ],
  });

  const spawned = local.spawnHarness({
    session: 's-worker',
    host: 's-worker',
    bin: 'claude',
    args: [],
    cwd: '/work/proj',
    env: {},
    cols: 80,
    rows: 24,
  });

  const session = buildMockSession({
    id: toSessionID('s-worker'),
    state: 'working',
    pty: {
      ...spawned,
      waitForExit: () => Promise.resolve(false),
      killForced: () => {
        throw new Error('kill EPERM');
      },
    },
  });

  ctx.registry.sessions.push(session);

  await ctx.killer.kill(session.id, true);

  await waitFor(() => {
    expect(ctx.callbacks.log).toHaveBeenCalledExactlyOnceWith(
      'atc could not check that the stopped harness of session s-worker ended (kill EPERM)',
    );
  });

  expect(ctx.killer.hasEndingHarness(session.id)).toBeTrue();
});

test('it leaves a stopped session unchanged when the kill only stops', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        kind: 'local-pty',
        identity: buildTargetIdentity('local-pty', {}),
        provider: buildStubMemoryProvider(),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({ id: toSessionID('s-dead'), lastMsg: 'killed', desired: 'stop' }),
  );

  const outcome = await ctx.killer.kill(toSessionID('s-dead'), true);

  expect(outcome).toBe('unchanged');
  expect(ctx.registry.sessions.map((session) => session.id)).toStrictEqual([toSessionID('s-dead')]);
});

test('it saves the stop of a session whose agent already crashed', async () => {
  const ctx = await setupTest({ targets: [buildMockExecutionTarget({ id: 'local' })] });

  ctx.registry.sessions.push(
    buildMockSession({ id: toSessionID('s-crashed'), lastMsg: 'process exited', crashed: true }),
  );

  const outcome = await ctx.killer.kill(toSessionID('s-crashed'), true);
  const [entry] = await ctx.store.loadFleet();

  invariant(entry);

  expect(outcome).toBe('stopped');
  expect(entry).toMatchObject({ exited: true, desired: 'stop' });
  expect(entry.crashed).toBeUndefined();
});

test('it saves the stop of a crashed sub-session when its parent is stopped', async () => {
  const provider = buildStubMemoryProvider();

  const ctx = await setupTest({ targets: [buildMockExecutionTarget({ id: 'local', provider })] });

  const parent = buildMockSession({
    id: toSessionID('s-parent'),
    state: 'working',
    pty: provider.spawnHarness({
      session: 's-parent',
      host: 's-parent',
      bin: 'claude',
      args: [],
      cwd: '/work/proj',
      env: {},
      cols: 80,
      rows: 24,
    }),
  });

  const child = buildMockSession({ id: toSessionID('s-child'), parent: parent.id });

  ctx.registry.sessions.push(parent, child);

  await ctx.killer.kill(parent.id, true);

  expect(child).toMatchObject({ desired: 'stop', lastMsg: 'killed' });
});

test('it saves the stop of a crashed sub-session when its crashed parent is stopped', async () => {
  const ctx = await setupTest({ targets: [buildMockExecutionTarget({ id: 'local' })] });

  const parent = buildMockSession({ id: toSessionID('s-parent') });
  const child = buildMockSession({ id: toSessionID('s-child'), parent: parent.id });

  ctx.registry.sessions.push(parent, child);

  await ctx.killer.kill(parent.id, true);

  expect(child).toMatchObject({ desired: 'stop', lastMsg: 'killed' });
});

test('it saves on a second stop a stop whose first save failed', async () => {
  const ctx = await setupTest({ targets: [buildMockExecutionTarget({ id: 'local' })] });

  ctx.registry.sessions.push(
    buildMockSession({ id: toSessionID('s-unsaved'), desired: 'stop', lastMsg: 'killed' }),
  );

  await ctx.killer.kill(toSessionID('s-unsaved'), true);

  const fleet = await ctx.store.loadFleet();

  expect(fleet).toMatchObject([{ sessionID: 's-unsaved', exited: true, desired: 'stop' }]);
});

test('it saves the stop of a sub-session that crashed after its parent was stopped', async () => {
  const ctx = await setupTest({ targets: [buildMockExecutionTarget({ id: 'local' })] });

  const parent = buildMockSession({ id: toSessionID('s-parent'), desired: 'stop' });
  const child = buildMockSession({ id: toSessionID('s-child'), parent: parent.id });

  ctx.registry.sessions.push(parent, child);

  const outcome = await ctx.killer.kill(parent.id, true);

  expect(outcome).toBe('stopped');
  expect(child.desired).toBe('stop');
});
