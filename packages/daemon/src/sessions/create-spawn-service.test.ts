import { Database } from 'bun:sqlite';
import { expect, mock, spyOn, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import type { CommandSpec } from '@atc/plugin-api';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { systemClock } from '@zgeoff/std';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import { buildTargetAccessFromGrants } from '../auth/build-target-access-from-grants';
import type { ExecutionTarget } from '../fleet/build-execution-targets';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubLocalProvider } from '../test-utils/build-stub-local-provider';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createIdempotencyLedger } from '../transport/create-idempotency-ledger';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSessionTurns } from './create-session-turns';
import { createSpawnService } from './create-spawn-service';

interface SetupTestConfig {
  readonly targets: readonly ExecutionTarget[];
  readonly defaultTarget: string | null;
  readonly workspaceRoots?: Readonly<{
    root: string | null;
    targetRoots: ReadonlyMap<string, string>;
  }>;

  readonly gitTransports?: readonly string[];
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-spawn-service-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const db = new Database(dbPath);

  registerTestCleanup(() => {
    db.close();
  });

  const runtimes = new Map<SessionID, SessionRuntime>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [
      buildStubHarnessAdapter(),
      { ...buildStubHarnessAdapter({ id: 'codex' }), headless: buildStubHeadlessTurns().headless },
    ],
    targets: config.targets,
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

  const recorder = buildStubLog();

  manager.log = recorder.log;

  const ledger = createIdempotencyLedger(store, 'local', () => {}, systemClock);

  const startTurn = mock<
    (sessionID: SessionID, number: number, prompt: string, onEnded: () => void) => boolean
  >(() => true);

  const turns = createSessionTurns({
    manager,
    store,
    findRuntime: (id) => runtimes.get(id),
    startTurn,
    recordTurn: () => Promise.resolve(),
  });

  const spawns = createSpawnService({
    manager,
    store,
    clock: systemClock,
    ledger,
    findRuntime: (id) => runtimes.get(id),
    turns,
    gitTransports: config.gitTransports ?? ['https', 'ssh'],
    gitCredentials: new Map(),
    defaults: { defaultTarget: config.defaultTarget },
    ...(config.workspaceRoots === undefined ? {} : { workspaceRoots: config.workspaceRoots }),
    homeDir: '/home/wrangler',
  });

  return {
    directory: temporaryDirectory.path,
    db,
    store,
    manager,
    lines: recorder.lines,
    runtimes,
    startTurn,
    turns,
    spawns,
  };
}

test('it spawns a session on the target given and answers with its descriptor', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const answer = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  expect(answer).toMatchObject({
    session: { name: 'builder', cwd: ctx.directory, agent: 'claude' },
  });

  expect(answer).not.toContainKey('warnings');
  expect(provider.harnesses).toHaveLength(1);
});

test('it spawns a headless session with no terminal and starts its prompt as turn 1', async () => {
  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    startProcess: buildStubHeadlessTurns().startProcess,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const answer = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'reviewer',
      prompt: 'review the diff',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'codex',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'headless',
      outputSchema: { type: 'object' },
    }),
    null,
    null,
  );

  const session = ctx.manager.sessions.find((x) => x.id === answer.session.id);

  expect(answer).toMatchObject({ session: { name: 'reviewer' }, turn: 1 });
  expect(provider.harnesses).toBeEmpty();

  expect(session).toMatchObject({
    mode: 'headless',
    pty: null,
    keptHeadless: true,
    outputSchema: { type: 'object' },
  });

  expect(ctx.startTurn).toHaveBeenCalledExactlyOnceWith(
    answer.session.id,
    1,
    'review the diff',
    expect.any(Function),
  );
});

test('it removes a headless session whose first turn the store cannot save, and refuses its spawn', async () => {
  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    startProcess: buildStubHeadlessTurns().startProcess,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  spyOn(ctx.store, 'addTurn').mockRejectedValue(new Error('the disk is full'));

  const spawned = ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'reviewer',
      prompt: 'review the diff',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'codex',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'headless',
      outputSchema: null,
    }),
    null,
    null,
  );

  await expect(spawned).rejects.toThrow('the disk is full');

  expect({ sessions: ctx.manager.sessions, started: ctx.startTurn.mock.calls }).toStrictEqual({
    sessions: [],
    started: [],
  });
});

test("it gives a headless spawn's prompt turn 1 when another prompt arrives while the spawn finishes", async () => {
  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    startProcess: buildStubHeadlessTurns().startProcess,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const findAdapter = ctx.manager.findSessionAdapter.bind(ctx.manager);
  const later: Promise<number>[] = [];

  // The spawn's answer reads the session's adapter after the session is listed, so a prompt sent
  // here arrives while the spawn finishes.
  spyOn(ctx.manager, 'findSessionAdapter').mockImplementationOnce((session) => {
    later.push(ctx.turns.addTurn(session.id, 'run the tests', null));

    return findAdapter(session);
  });

  const answer = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'reviewer',
      prompt: 'review the diff',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'codex',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'headless',
      outputSchema: null,
    }),
    null,
    null,
  );

  expect({
    spawned: answer.turn,
    later: await Promise.all(later),
    first: ctx.startTurn.mock.calls[0]?.slice(1, 3),
  }).toStrictEqual({ spawned: 1, later: [2], first: [1, 'review the diff'] });
});

test('it refuses a headless spawn of an agent with no headless capability', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const spawned = ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'reviewer',
      prompt: 'review the diff',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'headless',
      outputSchema: null,
    }),
    null,
    null,
  );

  await expect(spawned).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'agent_not_headless' },
  });
});

test.each([
  ['declares no headless capability', { capabilities: { headless: false } }],
  ['starts no process', {}],
])('it refuses a headless spawn on a target whose provider %s', async (_label, shape) => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty', ...shape });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const spawned = ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'reviewer',
      prompt: 'review the diff',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'codex',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'headless',
      outputSchema: null,
    }),
    null,
    null,
  );

  await expect(spawned).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'target_not_headless' },
  });
});

test('it records the directory of a spawned session in the spawn history', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'local',
  });

  await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 80,
      rows: 24,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  const dirs = await ctx.store.readSpawnDirs();

  expect(dirs).toStrictEqual([
    { cwd: ctx.directory, grant: { target: 'local', targetIdentity: 'local-pty:test' } },
  ]);
});

test('it spawns a session whose folder the store refuses to record', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  ctx.db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON spawn_history BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  const answer = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  await waitFor(() => {
    expect(ctx.lines).toSatisfyAny((line: string) =>
      line.startsWith(
        `atc spawn-dir event=unrecorded session=${answer.session.id} error=SQLiteError`,
      ),
    );
  });
});

test('it marks a spawned session to write the last-used agent once it starts', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'local',
  });

  const answer = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 80,
      rows: 24,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  expect(ctx.runtimes.get(toSessionID(answer.session.id))?.pendingLastUsed).toBeTrue();
});

test('it answers a retried keyed spawn with the first session and spawns once', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const plan = () =>
    ({
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 80,
      rows: 24,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }) as const;

  const first = await ctx.spawns.spawnSession(plan, { key: 'k-1', payloadHash: 'h-1' }, null);
  const second = await ctx.spawns.spawnSession(plan, { key: 'k-1', payloadHash: 'h-1' }, null);

  expect(second.session.id).toBe(first.session.id);
  expect(provider.harnesses).toHaveLength(1);
});

test('it refuses a spawn under a parent the access does not reach as an unknown session', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const parent = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'lead',
      prompt: '',
      cols: 80,
      rows: 24,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  const spawned = ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'helper',
      prompt: '',
      cols: 80,
      rows: 24,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: toSessionID(parent.session.id),
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    buildTargetAccessFromGrants([]),
  );

  await expect(spawned).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it resolves a spawn that names no target to the default target', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        identity: 'local-pty:box',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'box',
  });

  expect(ctx.spawns.resolveSpawnTarget(undefined)).toBe('box');
});

test('it refuses a spawn that names no target when the config gives no default', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'box',
        identity: 'local-pty:box',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: null,
  });

  expect(() => ctx.spawns.resolveSpawnTarget(undefined)).toThrow(
    expect.objectContaining({ code: 'target_config_invalid' }),
  );
});

test('it refuses a spawn to a target the config does not hold', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'local',
  });

  expect(() => ctx.spawns.resolveSpawnTarget('elsewhere')).toThrow(
    expect.objectContaining({ code: 'unknown_target' }),
  );
});

test('it refuses a workspace on a target that cannot transfer an archive', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({
          kind: 'local-pty',
          capabilities: { transfer: false },
        }),
      }),
    ],
    defaultTarget: 'local',
  });

  expect(() => {
    ctx.spawns.requireWorkspaceTarget('local');
  }).toThrow(expect.objectContaining({ code: 'unsupported_operation' }));
});

test('it lands a spawn under a sub-session under the parent of that sub-session', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'local',
  });

  const lead = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'lead',
      prompt: '',
      cols: 80,
      rows: 24,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  const helper = await ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'helper',
      prompt: '',
      cols: 80,
      rows: 24,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: toSessionID(lead.session.id),
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'local',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  expect(ctx.spawns.resolveSpawnParent(toSessionID(helper.session.id))).toBe(
    toSessionID(lead.session.id),
  );
});

test('it answers missing for a spawn under a session the daemon does not hold', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'local',
  });

  expect(ctx.spawns.resolveSpawnParent(toSessionID('s-gone'))).toBe('missing');
});

test('it lands a git workspace under the root its target configures over the global root', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'local',
    workspaceRoots: { root: '/srv/all', targetRoots: new Map([['local', '/srv/local']]) },
  });

  const directory = ctx.spawns.buildDefaultWorkspaceDir('local', {
    kind: 'git',
    url: 'https://example.com/team/widgets.git',
    ref: 'main',
  });

  expect(directory).toBe('/srv/local/widgets-main');
});

test('it lands a git workspace under the daemon home when no root applies', async () => {
  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
    defaultTarget: 'local',
  });

  const directory = ctx.spawns.buildDefaultWorkspaceDir('local', {
    kind: 'git',
    url: 'https://example.com/team/widgets.git',
  });

  expect(directory).toBe('/home/wrangler/.local/share/atc/workspaces/widgets');
});

test('it clones a workspace on the daemon side for a remote target that does not clone on its host', async () => {
  const git = await createGitFixture({ prefix: 'atc-spawn-service-git-' });

  const provider = buildStubLocalProvider({
    kind: 'cloud',
    remote: true,
    guest: { directory: join(git.directory, 'guest'), atc: null },
    cloneOnTarget: false,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'far', identity: 'cloud:test', provider })],
    defaultTarget: 'far',
    gitTransports: ['file'],
  });

  const directory = join(ctx.directory, 'ws');

  await ctx.spawns.spawnSession(
    () => ({
      cwd: directory,
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'far',
      workspace: { kind: 'git', url: git.upstream, ref: 'main' },
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  expect(provider.transfers).toPartiallyContain({ directory });

  expect(provider.commands).toSatisfyAll(
    (command: CommandSpec) => !command.argv.join(' ').includes('clone'),
  );
});

test('it clones a workspace inside the host for a remote target that clones on its host', async () => {
  const git = await createGitFixture({ prefix: 'atc-spawn-service-git-' });

  const provider = buildStubLocalProvider({
    kind: 'cloud',
    remote: true,
    guest: { directory: join(git.directory, 'guest'), atc: null },
    cloneOnTarget: true,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'far', identity: 'cloud:test', provider })],
    defaultTarget: 'far',
    gitTransports: ['file'],
  });

  const directory = join(ctx.directory, 'ws');

  await ctx.spawns.spawnSession(
    () => ({
      cwd: directory,
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'far',
      workspace: { kind: 'git', url: git.upstream, ref: 'main' },
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  expect(provider.transfers).not.toPartiallyContain({ directory });

  expect(provider.commands).toSatisfyAny((command: CommandSpec) =>
    command.argv.join(' ').includes('clone'),
  );
});

test.each([
  ['true', { hostGitIdentity: true }, 'Example Builder <builder@example.com>'],
  ['false', { hostGitIdentity: false }, ' <>'],
  ['absent', {}, ' <>'],
])(
  'it writes the git identity a remote checkout takes when the identity flag is %s',
  async (_label, flags, expected) => {
    const git = await createGitFixture({ prefix: 'atc-spawn-service-git-' });

    const gitConfig = join(git.directory, 'daemon.gitconfig');

    writeFileSync(gitConfig, '[user]\n\tname = Example Builder\n\temail = builder@example.com\n');
    updateEnv('GIT_CONFIG_GLOBAL', gitConfig);
    updateEnv('GIT_CONFIG_NOSYSTEM', '1');

    const provider = buildStubLocalProvider({
      kind: 'cloud',
      remote: true,
      guest: { directory: join(git.directory, 'guest'), atc: null },
      cloneOnTarget: false,
      ...flags,
    });

    const ctx = await setupTest({
      targets: [buildMockExecutionTarget({ id: 'far', identity: 'cloud:test', provider })],
      defaultTarget: 'far',
      gitTransports: ['file'],
    });

    const directory = join(ctx.directory, 'ws');

    await ctx.spawns.spawnSession(
      () => ({
        cwd: directory,
        name: 'builder',
        prompt: '',
        cols: 100,
        rows: 30,
        resume: false,
        namedBy: 'user',
        agent: 'claude',
        parent: null,
        spawner: null,
        atcAccess: null,
        overrides: {},
        target: 'far',
        workspace: { kind: 'git', url: git.upstream, ref: 'main' },
        scope: null,
        autoDir: false,
        mode: 'pty',
        outputSchema: null,
      }),
      null,
      null,
    );

    // the checkout's own config file, read by path, so no git variable in
    // this process's environment picks another repository
    const checkoutConfig = join(directory, '.git', 'config');

    const name = await $`git config --file ${checkoutConfig} --get user.name`.nothrow().text();
    const email = await $`git config --file ${checkoutConfig} --get user.email`.nothrow().text();

    expect(`${name.trim()} <${email.trim()}>`).toBe(expected);
  },
);

test('it refuses a git spawn with a credentialRef the config does not list before any git runs on a target that takes the host git identity', async () => {
  const provider = buildStubLocalProvider({
    kind: 'cloud',
    remote: true,
    guest: { directory: '/nonexistent/guest', atc: null },
    cloneOnTarget: false,
    hostGitIdentity: true,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'far', identity: 'cloud:test', provider })],
    defaultTarget: 'far',
  });

  createStubBin(ctx.directory, 'git', {
    script: `#!/bin/sh\necho ran >> '${join(ctx.directory, 'git-ran')}'\nexit 1\n`,
  });

  updateEnv('PATH', `${ctx.directory}:${process.env['PATH'] ?? ''}`);
  updateEnv('ATC_TEST_SPAWN_CRED', 'fixture-not-a-secret');

  const spawned = ctx.spawns.spawnSession(
    () => ({
      cwd: join(ctx.directory, 'ws'),
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'far',
      workspace: {
        kind: 'git',
        url: 'https://example.com/app.git',
        ref: 'main',
        credentialRef: { kind: 'env', name: 'ATC_TEST_SPAWN_CRED' },
      },
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  await expect(spawned).rejects.toMatchObject({ code: 'bad_args' });

  expect(existsSync(join(ctx.directory, 'git-ran'))).toBeFalse();
});

test('it refuses a spawn to a target the config does not hold and starts no session', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  const spawn = ctx.spawns.spawnSession(
    () => ({
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      resume: false,
      namedBy: 'user',
      agent: 'claude',
      parent: null,
      spawner: null,
      atcAccess: null,
      overrides: {},
      target: 'nope',
      workspace: null,
      scope: null,
      autoDir: false,
      mode: 'pty',
      outputSchema: null,
    }),
    null,
    null,
  );

  await expect(spawn).rejects.toMatchObject({ code: 'unknown_target', data: { target: 'nope' } });

  expect(ctx.manager.collectDescriptors()).toStrictEqual([]);
  expect(provider.harnesses).toStrictEqual([]);
});

test('it expands a ~ in a requested plugin folder against the home of the daemon', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    defaultTarget: 'local',
  });

  expect(() => ctx.spawns.requirePluginDirs('local', [], ['~/plugins/band'])).toThrow(
    expect.objectContaining({
      code: 'bad_args',
      message: "plugin folder '/home/wrangler/plugins/band' does not exist",
    }),
  );
});
