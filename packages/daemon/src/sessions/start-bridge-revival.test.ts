import { expect, mock, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { ExecutionProvider } from '@atc/plugin-api';
import type { HookEvent } from '@atc/protocol/session';
import { toSessionID } from '@atcx/contract';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import type { TapClient } from '../types';
import { createTapRegistry } from './create-tap-registry';
import type { Session } from './session';
import { startBridgeRevival } from './start-bridge-revival';

interface SetupTestConfig {
  readonly remote: boolean;

  readonly transferArchive?: ExecutionProvider['transferArchive'];
}

function setupTest(config: SetupTestConfig) {
  const clock = buildStubClock(100_000);
  const taps = createTapRegistry<TapClient>();
  const sessions: Session[] = [];

  const ended = new Set<string>();

  const notes: HookEvent[] = [];
  const logs: string[] = [];

  const provider = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: config.remote,
    guest: {
      directory: '/var/lib/orchard-scratch/atc',
      atc: '/var/lib/orchard-scratch/atc/bin/atc',
    },
    transferArchive: config.transferArchive ?? (() => Promise.resolve()),
  });

  const planGuestBridgeFiles = mock<(atc: string, writtenAt: number) => Record<string, string>>(
    () => ({
      'atc-bridge/hooks/atc-cli.ts':
        'export const ATC_CLI = ["/var/lib/orchard-scratch/atc/bin/atc"];\n',
    }),
  );

  const adapter = {
    ...buildStubHarnessAdapter({ takesMessages: true }),
    planGuestBridgeFiles,
  };

  const revival = startBridgeRevival({
    manager: {
      sessions,
      findSessionAdapter: () => adapter,
      requireExecution: () => ({ provider, identity: 'remote-vm:test' }),
      log: (line) => {
        logs.push(line);
      },
    },
    taps,
    clock,
    isProcessEnded: (sessionID) => ended.has(sessionID),
    applyNote: (hookEvent) => {
      notes.push(hookEvent);

      return Promise.resolve();
    },
  });

  registerTestCleanup(() => {
    revival.stop();
  });

  const client: TapClient = { sendEvent: () => {} };

  return {
    clock,
    taps,
    sessions,
    ended,
    notes,
    logs,
    provider,
    client,
    revival,
    planGuestBridgeFiles,
  };
}

test('it writes the bridge mod of a running remote session whose tap stays gone for 30 s', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(1);
  });

  expect(ctx.provider.transfers[0]?.directory).toBe(
    '/var/lib/orchard-scratch/atc/sessions/s-bridge',
  );

  expect(ctx.provider.transfers[0]?.host).toBe('s-bridge');

  expect(new TextDecoder().decode(ctx.provider.transfers[0]?.archive)).toInclude(
    'export const ATC_CLI = ["/var/lib/orchard-scratch/atc/bin/atc"];',
  );
});

test('it writes the bridge mod of a remote session whose tap never attaches in the 10 s after its agent starts', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  ignoreRejection(
    ctx.revival.watchAgentStart(id),
    'the test checks the transfers, and the hold only resolves',
  );

  ctx.clock.advance(10_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(1);
  });

  expect(ctx.provider.transfers[0]?.directory).toBe(
    '/var/lib/orchard-scratch/atc/sessions/s-bridge',
  );
});

test('it plans each write of the mod with the time of that write', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  ignoreRejection(
    ctx.revival.watchAgentStart(id),
    'the test checks the transfers, and the hold only resolves',
  );

  ctx.clock.advance(10_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([30_000]);
  });

  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(2);
  });

  expect(ctx.planGuestBridgeFiles.mock.calls).toStrictEqual([
    ['/var/lib/orchard-scratch/atc/bin/atc', 110_000],
    ['/var/lib/orchard-scratch/atc/bin/atc', 140_000],
  ]);
});

test('it holds an agent start until the mod is written again when no tap attaches in 10 s', async () => {
  const transfer = Promise.withResolvers<void>();
  const ctx = setupTest({ remote: true, transferArchive: () => transfer.promise });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  const order: string[] = [];

  const held = (async () => {
    await ctx.revival.watchAgentStart(id);

    order.push('start went on');
  })();

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  ctx.clock.advance(10_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(1);
  });

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  order.push('write ended');
  transfer.resolve();

  await held;

  expect(order).toStrictEqual(['write ended', 'start went on']);
});

test('it holds an agent start that comes while the daemon waits for a lost tap', async () => {
  const transfer = Promise.withResolvers<void>();
  const ctx = setupTest({ remote: true, transferArchive: () => transfer.promise });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);

  const order: string[] = [];

  const held = (async () => {
    await ctx.revival.watchAgentStart(id);

    order.push('start went on');
  })();

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  ctx.clock.advance(10_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(1);
  });

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  order.push('write ended');
  transfer.resolve();

  await held;

  expect(order).toStrictEqual(['write ended', 'start went on']);
});

test('it lets an agent start go on as soon as its tap attaches', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  const order: string[] = [];

  const held = (async () => {
    await ctx.revival.watchAgentStart(id);

    order.push('start went on');
  })();

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  order.push('tap attached');
  ctx.taps.attach(id, ctx.client);

  await held;

  ctx.clock.advance(10_000);

  expect([order, ctx.provider.transfers]).toStrictEqual([['tap attached', 'start went on'], []]);
});

test('it lets an agent start go on at once when its tap is already attached', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);

  await ctx.revival.watchAgentStart(id);

  ctx.clock.advance(10_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
});

test('it lets an agent start go on at once for a session on the daemon machine', async () => {
  const ctx = setupTest({ remote: false });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  await ctx.revival.watchAgentStart(id);

  ctx.clock.advance(30_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
});

test('it lets a held agent start go on when the revival stops', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  const order: string[] = [];

  const held = (async () => {
    await ctx.revival.watchAgentStart(id);

    order.push('start went on');
  })();

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  order.push('revival stopped');
  ctx.revival.stop();

  await held;

  expect(order).toStrictEqual(['revival stopped', 'start went on']);
});

test('it writes nothing when a tap attaches in the 10 s after the agent starts', () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  ignoreRejection(
    ctx.revival.watchAgentStart(id),
    'the test checks the transfers, and the hold only resolves',
  );

  ctx.clock.advance(5000);
  ctx.taps.attach(id, ctx.client);
  ctx.clock.advance(25_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
});

test('it records a note in the session events when it writes the mod again', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.detachAll(ctx.client);
  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.notes).toHaveLength(1);
  });

  expect(ctx.notes).toStrictEqual([
    {
      atcId: id,
      event: 'Note',
      payload: {
        kind: 'note',
        label: 'progress',
        text: 'atc: this session has had no atc-bridge tap for a while, so its note and answer tools may be gone. atc wrote the bridge mod again, and Claude Code loads it once more when the current turn ends. If the tools stay gone after that, restart the session.',
      },
    },
  ]);
});

test('it writes nothing when a tap attaches again before the wait ends', () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(10_000);
  ctx.taps.attach(id, ctx.client);
  ctx.clock.advance(20_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
});

test('it logs each write in the daemon log', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.logs).toStrictEqual([
      'session s-bridge: its atc-bridge tap was gone, so atc wrote the mod again',
    ]);
  });
});

test('it writes the mod once a session that slept through the wait wakes', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  const session = buildMockSession({ id, pty, state: 'working' });

  ctx.sessions.push(session);
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);

  session.pty = null;
  session.suspended = true;

  ctx.clock.advance(30_000);

  session.pty = pty;
  session.suspended = false;

  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(1);
  });
});

test('it logs a failed write, notes nothing, and writes again after a later tap loss', async () => {
  const ctx = setupTest({
    remote: true,
    transferArchive: () => Promise.reject(new Error('the VM host refused the transfer')),
  });

  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.logs).toStrictEqual([
      'session s-bridge: writing its atc-bridge mod again failed: Error: the VM host refused the transfer',
    ]);
  });

  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(60_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(2);
  });

  expect(ctx.notes).toStrictEqual([]);
});

test('it writes nothing for a session on the daemon machine', () => {
  const ctx = setupTest({ remote: false });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
  expect(ctx.notes).toStrictEqual([]);
});

test('it waits at most 30 min between writes', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));

  for (let loss = 1; loss <= 8; loss += 1) {
    ctx.taps.attach(id, ctx.client);
    ctx.taps.removeSession(id);
    ctx.clock.advance(30 * 60_000);

    await waitFor(() => {
      expect(ctx.notes).toHaveLength(loss);
    });
  }

  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);

  expect(ctx.clock.collectPending()).toStrictEqual([30 * 60_000]);
});

test('it waits 30 s from the latest tap loss', () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(20_000);
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(20_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
  expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
});

test('it writes nothing for a session whose agent process ended', () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.ended.add(id);
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
});

test('it writes nothing for a session without a terminal', () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  ctx.sessions.push(buildMockSession({ id, pty: null, state: 'exited' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
});

test('it writes nothing and keeps waiting while the host sleeps', () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  ctx.sessions.push(buildMockSession({ id, pty: null, state: 'working', suspended: true }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  expect(ctx.provider.transfers).toStrictEqual([]);
  expect(ctx.clock.collectPending()).toStrictEqual([30_000]);
});

test('it doubles the wait after each write for a session that keeps losing its tap', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.notes).toHaveLength(1);
  });

  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(60_000);

  await waitFor(() => {
    expect(ctx.notes).toHaveLength(2);
  });

  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);

  expect(ctx.clock.collectPending()).toStrictEqual([120_000]);
});

test('it writes again after the doubled wait for a tap lost while a write was under way', async () => {
  const transfer = Promise.withResolvers<void>();
  const ctx = setupTest({ remote: true, transferArchive: () => transfer.promise });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  transfer.resolve();

  await waitFor(() => {
    expect(ctx.notes).toHaveLength(1);
  });

  ctx.clock.advance(60_000);

  await waitFor(() => {
    expect(ctx.provider.transfers).toHaveLength(2);
  });
});

test('it writes again after the doubled wait when no tap attaches after a write', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([60_000]);
  });

  ctx.clock.advance(60_000);

  await waitFor(() => {
    expect(ctx.notes).toHaveLength(2);
  });

  expect(ctx.provider.transfers).toHaveLength(2);
});

test('it writes nothing more once a tap attaches after a write', async () => {
  const ctx = setupTest({ remote: true });
  const id = toSessionID('s-bridge');

  const pty = ctx.provider.spawnHarness({
    session: id,
    host: id,
    bin: 'claude',
    args: [],
    cwd: '/work',
    env: {},
    cols: 80,
    rows: 24,
  });

  ctx.sessions.push(buildMockSession({ id, pty, state: 'working' }));
  ctx.taps.attach(id, ctx.client);
  ctx.taps.removeSession(id);
  ctx.clock.advance(30_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([60_000]);
  });

  ctx.taps.attach(id, ctx.client);
  ctx.clock.advance(60 * 60_000);

  expect(ctx.provider.transfers).toHaveLength(1);
  expect(ctx.clock.collectPending()).toStrictEqual([]);
});
