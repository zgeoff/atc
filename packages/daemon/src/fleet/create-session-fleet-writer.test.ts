import { Database } from 'bun:sqlite';
import { expect, mock, test } from 'bun:test';
import { linkSync, readdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildTargetIdentity } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createSessionRegistry } from '../sessions/create-session-registry';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildSeeder } from '../test-utils/build-seeder';
import { buildStubLog } from '../test-utils/build-stub-log';
import { createSessionFleetWriter } from './create-session-fleet-writer';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-fleet-writer-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const recorder = buildStubLog();

  const registry = createSessionRegistry({
    fallback: buildMockAgentAdapter(),
    adapters: [],
    targets: [],
    targetErrors: [],
    callbacks: { onEvent: mock<() => void>() },
  });

  const statusPath = join(temporaryDirectory.path, 'status.json');

  const writer = createSessionFleetWriter({
    registry,
    store,
    statusPath,
    callbacks: { onChange: mock<() => void>(), log: recorder.log, findRecords: () => null },
  });

  const deps = { store, dbPath, clock: buildStubClock(1000) };

  return {
    ...deps,
    directory: temporaryDirectory.path,
    statusPath,
    registry,
    writer,
    lines: recorder.lines,
    seed: buildSeeder(deps),
  };
}

test('it persists a sub-session link by the parent atc session id', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
      mode: 'headless',
      state: 'working',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
    }),
    buildMockSession({
      id: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      mode: 'headless',
      state: 'working',
      parent: toSessionID('s-c-parent'),
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 2000,
    }),
  );

  await ctx.writer.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: toSessionID('s-c-parent'),
      name: 'wrangler',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-parent'),
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
    },
    {
      sessionID: toSessionID('s-c-child'),
      name: 'worker',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-child'),
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 2000,
      parent: toSessionID('s-c-parent'),
    },
  ]);
});

test('it stores a sub-session under a sub-session that resumed their parent agent session', async () => {
  const ctx = await setupTest();

  const parent = buildMockSession({
    id: toSessionID('s-parent'),
    name: 'wrangler',
    agentSessionID: toAgentSessionID('c-parent'),
    target: 'local',
    targetIdentity: buildTargetIdentity('local-pty', {}),
  });

  const child = buildMockSession({
    id: toSessionID('s-child'),
    name: 'worker',
    agentSessionID: toAgentSessionID('c-child'),
    mode: 'headless',
    state: 'working',
    parent: parent.id,
    target: 'local',
    targetIdentity: buildTargetIdentity('local-pty', {}),
  });

  ctx.registry.sessions.push(parent, child);

  await ctx.writer.writeFleet();

  const resumed = buildMockSession({
    id: toSessionID('s-resumed'),
    name: 'wrangler',
    agentSessionID: toAgentSessionID('c-parent'),
    mode: 'headless',
    state: 'working',
    target: 'local',
    targetIdentity: buildTargetIdentity('local-pty', {}),
  });

  ctx.registry.remove(parent);
  ctx.registry.sessions.push(resumed);

  child.parent = resumed.id;

  await ctx.writer.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored.map((entry) => [entry.sessionID, entry.parent])).toStrictEqual([
    [toSessionID('s-child'), toSessionID('s-resumed')],
    [toSessionID('s-resumed'), undefined],
  ]);
});

test('it persists a session the agent has not yet given a session id', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-booting'),
      name: 'booting',
      cwd: '/work/proj',
      agent: 'claude',
      mode: 'headless',
      state: 'working',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
    }),
  );

  await ctx.writer.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: toSessionID('s-booting'),
      name: 'booting',
      cwd: '/work/proj',
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
    },
  ]);
});

test('it persists the agent home the session launched with', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-homed'),
      name: 'homed',
      cwd: '/work/proj',
      agent: 'codex',
      mode: 'headless',
      state: 'working',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
      agentHome: '/tmp/atc/sessions/s-homed/codex-home',
    }),
  );

  await ctx.writer.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: toSessionID('s-homed'),
      name: 'homed',
      cwd: '/work/proj',
      agent: 'codex',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
      agentHome: '/tmp/atc/sessions/s-homed/codex-home',
    },
  ]);
});

test('it persists the clone root the session trusts in its guest config', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-trusted'),
      name: 'trusted',
      cwd: '/work/kiln',
      agent: 'claude',
      mode: 'headless',
      state: 'working',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
      trustedRoot: '/work/kiln',
    }),
  );

  await ctx.writer.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: toSessionID('s-trusted'),
      name: 'trusted',
      cwd: '/work/kiln',
      agent: 'claude',
      target: 'local',
      targetIdentity: buildTargetIdentity('local-pty', {}),
      lastAttachedAt: 1000,
      trustedRoot: '/work/kiln',
    },
  ]);
});

test.each([
  { title: 'that lost its agent', overrides: {}, exited: undefined },
  { title: 'the owner stopped', overrides: { desired: 'stop' as const }, exited: true },
  { title: 'the owner put to sleep', overrides: { desired: 'sleep' as const }, exited: true },
  { title: 'whose agent ended on its own', overrides: { ended: true as const }, exited: true },
])('it stores a session $title with exited as $exited', async (row) => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-gone'),
      agentSessionID: toAgentSessionID('c-gone'),
      mode: 'pty',
      pty: null,
      state: 'exited',
      ...row.overrides,
    }),
  );

  await ctx.writer.writeFleet();

  const [stored] = await ctx.store.loadFleet();

  invariant(stored);

  expect(stored.exited).toBe(row.exited);
});

test.each([
  { namedBy: 'user' as const, stored: 'user' },
  { namedBy: 'agent' as const, stored: 'agent' },
  { namedBy: 'auto' as const, stored: undefined },
])('it stores a name set by $namedBy as $stored', async (row) => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({ id: toSessionID('s-named'), name: 'tide tables', namedBy: row.namedBy }),
  );

  await ctx.writer.writeFleet();

  const [entry] = await ctx.store.loadFleet();

  invariant(entry);

  expect(entry.namedBy).toBe(row.stored);
});

test('it persists a harness kept inside a sleeping host as suspended while the operator still wants it running', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-dozer'),
      name: 'dozer',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-dozer'),
      agent: 'claude',
      mode: 'pty',
      pty: null,
      state: 'exited',
      desired: 'run',
      vm: 'asleep',
      suspended: true,
      target: 'box',
      targetIdentity: 'remote-vm:0123456789abcdef',
      lastAttachedAt: 1000,
    }),
  );

  await ctx.writer.writeFleet();

  const stored = await ctx.store.loadFleet();

  expect(stored).toStrictEqual([
    {
      sessionID: toSessionID('s-dozer'),
      name: 'dozer',
      cwd: '/work/proj',
      agentSessionID: toAgentSessionID('c-dozer'),
      agent: 'claude',
      exited: true,
      suspended: true,
      target: 'box',
      targetIdentity: 'remote-vm:0123456789abcdef',
      lastAttachedAt: 1000,
    },
  ]);
});

test('it logs a background fleet write that fails and keeps the change in memory', async () => {
  const ctx = await setupTest();

  const session = buildMockSession({ id: toSessionID('s-1'), name: 'renamed' });

  ctx.registry.sessions.push(session);

  const db = new Database(ctx.dbPath);

  const closeDB = registerTestCleanup(() => {
    db.close();
  });

  db.run('DROP TABLE fleet');

  closeDB();

  const written = await ctx.writer.tryWriteFleet(session.id);

  expect(written).toBeFalse();

  expect(ctx.lines).toStrictEqual([
    'atc fleet write for session s-1 failed (internal): no such table: fleet',
  ]);

  expect(ctx.registry.sessions).toStrictEqual([session]);
  expect(session.name).toBe('renamed');
});

test('it logs a background row update that fails', async () => {
  const ctx = await setupTest();

  const db = new Database(ctx.dbPath);

  const closeDB = registerTestCleanup(() => {
    db.close();
  });

  db.run('DROP TABLE fleet');

  closeDB();

  const updated = await ctx.writer.tryUpdateFleetEntry(toSessionID('s-1'), {
    result: 'the result',
  });

  expect(updated).toBeFalse();

  expect(ctx.lines).toStrictEqual([
    'atc fleet write for session s-1 failed (internal): no such table: fleet',
  ]);
});

test('it logs nothing for a background fleet write refused as stale_epoch', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(buildMockSession({ id: toSessionID('s-1'), name: 'renamed' }));
  ctx.seed.laterEpochSessionOwner({ session_id: 's-1', daemon_id: ctx.store.daemonID });

  const written = await ctx.writer.tryWriteFleet(toSessionID('s-1'));

  expect(written).toBeFalse();

  await expect(ctx.writer.writeFleet()).rejects.toMatchObject({ code: 'stale_epoch' });

  expect(ctx.lines).toStrictEqual([]);
});

test('it writes the state counts and the most urgent session name to the status file', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(
    buildMockSession({ name: 'busy', state: 'working' }),
    buildMockSession({ name: 'blocked', state: 'blocked' }),
    buildMockSession({ name: 'gone', state: 'exited' }),
  );

  ctx.writer.writeStatus();

  const status = await readFile(ctx.statusPath, 'utf8');

  expect(JSON.parse(status)).toStrictEqual({
    idle: 0,
    working: 1,
    blocked: 1,
    done: 0,
    error: 0,
    exited: 1,
    urgent: 'blocked',
  });
});

test('it replaces the status file through a temporary file and a rename', async () => {
  const ctx = await setupTest();

  writeFileSync(ctx.statusPath, '{"blocked":2}');
  linkSync(ctx.statusPath, join(ctx.directory, 'status.before'));

  ctx.registry.sessions.push(buildMockSession({ name: 'busy', state: 'working' }));
  ctx.writer.writeStatus();

  const before = await readFile(join(ctx.directory, 'status.before'), 'utf8');
  const status = await readFile(ctx.statusPath, 'utf8');

  expect(before).toBe('{"blocked":2}');

  expect(JSON.parse(status)).toStrictEqual({
    idle: 0,
    working: 1,
    blocked: 0,
    done: 0,
    error: 0,
    exited: 0,
    urgent: null,
  });

  expect(readdirSync(ctx.directory)).toSatisfyAll((name: string) => !name.endsWith('.tmp'));
});

test('it writes no urgent session to the status file when none needs the user', async () => {
  const ctx = await setupTest();

  ctx.registry.sessions.push(buildMockSession({ name: 'busy', state: 'working' }));
  ctx.writer.writeStatus();

  const status = await readFile(ctx.statusPath, 'utf8');

  expect(JSON.parse(status)).toStrictEqual({
    idle: 0,
    working: 1,
    blocked: 0,
    done: 0,
    error: 0,
    exited: 0,
    urgent: null,
  });
});
