import { expect, mock, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { toSessionID } from '@atcx/contract';
import { createBackgroundWork } from '@zgeoff/std';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionHarnesses } from './create-session-harnesses';
import { createSessionRegistry } from './create-session-registry';
import type { Session } from './session';

function setupTest(activeTurns: readonly string[] = []) {
  const provider = buildStubMemoryProvider();
  const recorder = buildStubLog();
  const clock = buildStubClock(1000);

  const callbacks = {
    onOutput: mock<() => void>(),
    onEvent: mock<() => void>(),
    onProcessEnded: mock<() => void>(),
    log: recorder.log,
    getClock: () => clock,
    background: createBackgroundWork({
      onError: (error) => {
        recorder.log(String(error));
      },
    }),
  };

  const registry = createSessionRegistry({
    fallback: null,
    adapters: [],
    targets: [buildMockExecutionTarget({ id: 'local', provider })],
    targetErrors: [],
    callbacks,
  });

  const fleet = { emitChange: mock<() => void>(), tryWriteFleet: mock() };
  const killer = { updateSuspended: mock<() => void>() };

  const harnesses = createSessionHarnesses({
    registry,
    fleet,
    killer,
    callbacks,
    hasActiveTurn: (id) => activeTurns.includes(id),
  });

  const start = (session: Session) => {
    session.pty = provider.spawnHarness({
      session: session.id,
      host: session.hostKey,
      bin: 'claude',
      args: [],
      cwd: '/work',
      env: {},
      cols: 80,
      rows: 24,
    });

    registry.sessions.push(session);
    harnesses.attachHarness(session, session.pty, false);

    const harness = provider.harnesses.at(-1);

    invariant(harness);

    return harness;
  };

  return {
    clock,
    provider,
    registry,
    fleet,
    killer,
    callbacks,
    harnesses,
    start,
    lines: recorder.lines,
  };
}

test('it mints each bridge binding at a fresh epoch with the fields given', () => {
  const ctx = setupTest();

  const first = ctx.harnesses.mintBridgeBinding(
    toSessionID('s-1'),
    'local',
    'local-pty:one',
    toSessionID('s-1'),
  );

  const second = ctx.harnesses.mintBridgeBinding(
    toSessionID('s-2'),
    'remote-vm',
    'remote-vm:two',
    toSessionID('s-1'),
  );

  expect(first).toStrictEqual({
    sessionID: toSessionID('s-1'),
    target: 'local',
    targetIdentity: 'local-pty:one',
    hostKey: toSessionID('s-1'),
    epoch: 1,
  });

  expect(second).toStrictEqual({
    sessionID: toSessionID('s-2'),
    target: 'remote-vm',
    targetIdentity: 'remote-vm:two',
    hostKey: toSessionID('s-1'),
    epoch: 2,
  });
});

test('it counts a host as busy while a launch readies it and idle once the launch settles', async () => {
  const ctx = setupTest();
  const gate = Promise.withResolvers<string>();
  const readying = ctx.harnesses.withHostReadying(toSessionID('h-1'), () => gate.promise);
  const idleWhileReadying = ctx.harnesses.isHostIdle(toSessionID('h-1'), 'local');

  gate.resolve('planned');

  await readying;

  expect(idleWhileReadying).toBeFalse();
  expect(ctx.harnesses.isHostIdle(toSessionID('h-1'), 'local')).toBeTrue();
});

test('it counts a host as busy while a session on it has a harness', () => {
  const ctx = setupTest();

  const session = buildMockSession({
    id: toSessionID('s-1'),
    hostKey: toSessionID('h-1'),
    target: 'local',
    state: 'working',
  });

  session.pty = ctx.provider.spawnHarness({
    session: 's-1',
    host: 'h-1',
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.registry.sessions.push(session);

  expect(ctx.harnesses.isHostIdle(toSessionID('h-1'), 'local')).toBeFalse();
});

test('it counts a host as busy while a session on it has a headless turn running or queued', () => {
  const ctx = setupTest(['s-1']);

  ctx.registry.sessions.push(
    buildMockSession({ id: toSessionID('s-1'), hostKey: toSessionID('h-1'), target: 'local' }),
  );

  expect({
    sharedHost: ctx.harnesses.isHostIdle(toSessionID('h-1'), 'local'),
    otherHost: ctx.harnesses.isHostIdle(toSessionID('h-2'), 'local'),
  }).toStrictEqual({ sharedHost: false, otherHost: true });
});

test('it passes the output of an attached harness to the output callback', () => {
  const ctx = setupTest();
  const session = buildMockSession({ id: toSessionID('s-1'), state: 'working' });

  const harness = ctx.provider.spawnHarness({
    session: 's-1',
    host: 's-1',
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  session.pty = harness;

  ctx.registry.sessions.push(session);
  ctx.harnesses.attachHarness(session, harness, false);
  ctx.provider.harnesses[0]?.emitData('hello');
  expect(ctx.callbacks.onOutput).toHaveBeenCalledExactlyOnceWith(session, 'hello');
});

test('it saves a session whose agent quit as soon as it exits', () => {
  const ctx = setupTest();

  const session = buildMockSession({
    id: toSessionID('s-1'),
    state: 'working',
    mode: 'pty',
  });

  const harness = ctx.provider.spawnHarness({
    session: 's-1',
    host: 's-1',
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  session.pty = harness;

  ctx.registry.sessions.push(session);
  ctx.harnesses.attachHarness(session, harness, false);
  ctx.provider.harnesses[0]?.emitExit({ exitCode: 0 });
  expect(session.state).toBe('exited');
  expect(session.lastMsg).toBe('process exited');
  expect(session.pty).toBeNull();
  expect(ctx.callbacks.onProcessEnded).toHaveBeenCalledExactlyOnceWith(session);
  expect(ctx.fleet.tryWriteFleet).toHaveBeenCalledExactlyOnceWith(session.id);
});

test('it saves nothing for a session whose agent crashed long after its start', () => {
  const ctx = setupTest();
  const session = buildMockSession({ state: 'working', restoredAtMs: 1000 });
  const harness = ctx.start(session);

  ctx.clock.advance(60_000);
  harness.emitExit({ exitCode: 1 });
  ctx.clock.advance(1000);

  expect(session.state).toBe('exited');
  expect(session.crashed).toBeUndefined();
  expect(ctx.fleet.tryWriteFleet).not.toHaveBeenCalled();
});

test('it saves a session as crashed when its agent crashes right after a restore', () => {
  const ctx = setupTest();
  const session = buildMockSession({ state: 'working', restoredAtMs: 1000 });
  const harness = ctx.start(session);

  harness.emitExit({ exitCode: 1 });
  ctx.clock.advance(1000);

  expect(session).toMatchObject({ crashed: true, lastMsg: 'crashed right after a restore' });
  expect(ctx.fleet.tryWriteFleet).toHaveBeenCalledExactlyOnceWith(session.id);
});

test('it saves no crash for an agent that ends as the daemon stops', () => {
  const ctx = setupTest();
  const session = buildMockSession({ state: 'working', restoredAtMs: 1000 });
  const harness = ctx.start(session);

  harness.emitExit({ exitCode: 143 });
  ctx.harnesses.stopCrashChecks();
  ctx.clock.advance(1000);

  expect(session.crashed).toBeUndefined();
  expect(ctx.fleet.tryWriteFleet).not.toHaveBeenCalled();
});

test('it saves no crash for a session the owner stopped right after it', () => {
  const ctx = setupTest();
  const session = buildMockSession({ state: 'working', restoredAtMs: 1000 });
  const harness = ctx.start(session);

  harness.emitExit({ exitCode: 1 });

  session.desired = 'stop';

  ctx.clock.advance(1000);

  expect(session.crashed).toBeUndefined();
});

test('it marks a session asleep and suspended and writes the fleet without reporting its process ended when its host sleeps', () => {
  const ctx = setupTest();

  const session = buildMockSession({
    id: toSessionID('s-1'),
    state: 'working',
    mode: 'pty',
  });

  const harness = ctx.provider.spawnHarness({
    session: 's-1',
    host: 's-1',
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  session.pty = harness;

  ctx.registry.sessions.push(session);
  ctx.harnesses.attachHarness(session, harness, true);
  ctx.provider.harnesses[0]?.emitExit({ exitCode: 0, reason: 'suspended' });
  expect(session.vm).toBe('asleep');
  expect(session.suspended).toBeTrue();
  expect(session.lastMsg).toBe('asleep');
  expect(ctx.fleet.tryWriteFleet).toHaveBeenCalledExactlyOnceWith(toSessionID('s-1'));
  expect(ctx.callbacks.onProcessEnded).not.toHaveBeenCalled();
});

test.each([
  ['ended', true],
  ['suspended', true],
  ['exited', false],
] as const)(
  'it records the end of a harness whose host reports %s as unconfirmed: %p',
  (reason, unconfirmed) => {
    const ctx = setupTest();
    const session = buildMockSession({ id: toSessionID('s-1'), state: 'working', mode: 'pty' });

    const harness = ctx.provider.spawnHarness({
      session: 's-1',
      host: 's-1',
      bin: 'claude',
      args: [],
      cwd: '/work',
      env: {},
      cols: 80,
      rows: 24,
    });

    session.pty = harness;

    ctx.registry.sessions.push(session);
    ctx.harnesses.attachHarness(session, harness, true);
    ctx.provider.harnesses[0]?.emitExit({ exitCode: 1, reason });
    expect(ctx.harnesses.unconfirmedEnds.has(toSessionID('s-1'))).toBe(unconfirmed);
  },
);

test('it clears an unconfirmed end once a new harness attaches to the session', () => {
  const ctx = setupTest();
  const session = buildMockSession({ id: toSessionID('s-1'), state: 'working', mode: 'pty' });

  const lost = ctx.provider.spawnHarness({
    session: 's-1',
    host: 's-1',
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  session.pty = lost;

  ctx.registry.sessions.push(session);
  ctx.harnesses.attachHarness(session, lost, true);

  ctx.provider.harnesses[0]?.emitExit({
    exitCode: 1,
    reason: 'ended',
    detail: 'the VM is stopped',
  });

  const reattached = ctx.provider.spawnHarness({
    session: 's-1',
    host: 's-1',
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  session.pty = reattached;

  ctx.harnesses.attachHarness(session, reattached, true);

  expect(ctx.harnesses.unconfirmedEnds.has(toSessionID('s-1'))).toBeFalse();
});

test('it logs and leaves the sessions on a host as they are when putting the host to sleep rejects', async () => {
  const ctx = setupTest();

  const provider = buildStubMemoryProvider({
    capabilities: { suspend: true },
    suspendHost: () => Promise.reject(new Error('host busy')),
  });

  const session = buildMockSession({
    id: toSessionID('s-1'),
    hostKey: toSessionID('h-1'),
    target: 'local',
    state: 'done',
    vm: 'awake',
  });

  ctx.registry.sessions.push(session);

  await expect(ctx.harnesses.trySuspendIdleHost(provider, toSessionID('h-1'), 'local')).toResolve();

  expect(ctx.lines).toStrictEqual([
    'atc could not put the host of session h-1 back to sleep after a refused start (host busy)',
  ]);

  expect(ctx.killer.updateSuspended).not.toHaveBeenCalled();
  expect(session.vm).toBe('awake');
  expect(ctx.fleet.emitChange).not.toHaveBeenCalled();
});

test('it takes a session as auth outdated when its host holds a newer revision', () => {
  const ctx = setupTest();
  const session = buildMockSession({ hostKey: toSessionID('h-1'), authRevision: 1 });

  ctx.harnesses.authRevisions.set(toSessionID('h-1'), 2);

  expect(ctx.harnesses.isAuthOutdated(session)).toBeTrue();
});

test('it takes a session as current when its host holds the revision it launched under', () => {
  const ctx = setupTest();
  const session = buildMockSession({ hostKey: toSessionID('h-1'), authRevision: 2 });

  ctx.harnesses.authRevisions.set(toSessionID('h-1'), 2);

  expect(ctx.harnesses.isAuthOutdated(session)).toBeFalse();
});

test('it leaves out of a crash check a session a client revived since', () => {
  const ctx = setupTest();
  const session = buildMockSession({ state: 'working', restoredAtMs: 1000 });
  const restored = ctx.start(session);

  restored.emitExit({ exitCode: 1 });
  delete session.restoredAtMs;
  const revived = ctx.start(session);

  revived.emitExit({ exitCode: 1 });
  ctx.clock.advance(1000);

  expect(session.crashed).toBeUndefined();
});
