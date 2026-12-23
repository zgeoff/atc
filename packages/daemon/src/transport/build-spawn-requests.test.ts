import { expect, mock, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAdapter } from '@atc/plugin-api';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toDaemonID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { systemClock } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import type { ExecutionTarget } from '../fleet/build-execution-targets';
import { createSessionManager } from '../sessions/create-session-manager';
import { createSessionRuntime } from '../sessions/create-session-runtime';
import type { SessionRuntime } from '../sessions/create-session-runtime';
import { createSpawnService } from '../sessions/create-spawn-service';
import { buildMockAgentEntry } from '../test-utils/build-mock-agent-entry';
import { buildMockAgentList } from '../test-utils/build-mock-agent-list';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockTargetEntry } from '../test-utils/build-mock-target-entry';
import { buildStubBrokeredAgentAdapter } from '../test-utils/build-stub-brokered-agent-adapter';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import type { DaemonContext } from '../types';
import { buildSpawnRequests } from './build-spawn-requests';
import { createIdempotencyLedger } from './create-idempotency-ledger';
import type { ConnectionIdentity } from './request-deps';

interface SetupConfig {
  readonly adapter: AgentAdapter;
  readonly target: ExecutionTarget;
}

async function setupTest(config: SetupConfig) {
  const temporaryDirectory = createTempDir('atc-spawn-requests-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const runtimes = new Map<SessionID, SessionRuntime>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [config.adapter],
    targets: [config.target],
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

  const spawns = createSpawnService({
    manager,
    store,
    clock: systemClock,
    ledger: createIdempotencyLedger(store, 'local', () => {}, systemClock),
    findRuntime: (id) => runtimes.get(id),
    turns: {
      reserveTurn: () => {
        throw new Error('a terminal spawn queues no turn');
      },
    },
    gitTransports: ['https', 'ssh'],
    gitCredentials: new Map(),
    defaults: { defaultTarget: config.target.id },
    homeDir: '/home/wrangler',
  });

  const daemon = buildStubDaemonContext({
    daemonID: toDaemonID('d-1'),
    findAdapter: (agent) => manager.findAdapter(agent),
    collectAgents: () =>
      buildMockAgentList({
        agents: [buildMockAgentEntry({ id: config.adapter.id, spawnTargets: [config.target.id] })],
        targets: [buildMockTargetEntry({ id: config.target.id })],
        spawnDefaults: { agent: config.adapter.id, target: config.target.id },
      }),
    requirePluginDirs: () => [],
    requireSkills: (skills) => [...skills],
    resolveSpawnParent: (parent) => spawns.resolveSpawnParent(parent),
    resolveSpawnTarget: (requested) => spawns.resolveSpawnTarget(requested),
    requireAgentTarget: (agent, target) => {
      spawns.requireAgentTarget(agent, target);
    },
    requireWorkspaceTarget: (target) => {
      spawns.requireWorkspaceTarget(target);
    },
    spawnSession: (plan, keyed, access) => spawns.spawnSession(plan, keyed, access),
  });

  const buildRequests = (identity: Partial<ConnectionIdentity> = {}) =>
    buildSpawnRequests({
      ctx: daemon,
      client: { sendOutput: () => {}, sendEvent: () => {} },
      identity: {
        principal: null,
        callerSession: null,
        peerSession: null,
        helloClient: 'test',
        ...identity,
      },
    });

  return {
    directory: temporaryDirectory.path,
    daemon,
    manager,
    requests: buildRequests(),
    buildRequests,
  };
}

test.each([
  ['a spawn', false],
  ['a resume', toAgentSessionID('a1')],
] as const)(
  'it refuses %s of an agent that takes the broker credential with a workspace on a target that reaches no broker, before materializing it',
  async (_kind, resume) => {
    const provider = buildStubMemoryProvider({ kind: 'local-pty' });

    const ctx = await setupTest({
      adapter: buildStubBrokeredAgentAdapter({
        id: 'glm',
        brokerRequired: true,
        isSelected: () => true,
      }),
      target: buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider }),
    });

    const cwd = join(ctx.directory, 'ws');

    const spawned = ctx.requests.applySpawn(
      {
        cwd,
        name: 'builder',
        prompt: '',
        cols: 100,
        rows: 30,
        agent: 'glm',
        target: 'local',
        resume,
        workspace: { kind: 'path', path: join(ctx.directory, 'source') },
      },
      ctx.daemon,
    );

    await expect(spawned).rejects.toMatchObject({
      code: 'auth_target_unsupported',
      data: { agent: 'glm', target: 'local' },
    });

    expect(existsSync(cwd)).toBe(false);

    expect({
      transfers: provider.transfers,
      commands: provider.commands,
      harnesses: provider.harnesses,
    }).toStrictEqual({ transfers: [], commands: [], harnesses: [] });
  },
);

test('it answers a spawn under a parent the daemon does not hold with no_such_session', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapter: buildStubBrokeredAgentAdapter({
      id: 'glm',
      brokerRequired: false,
      isSelected: () => false,
    }),
    target: buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider }),
  });

  const spawned = ctx.requests.applySpawn(
    {
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      agent: 'glm',
      target: 'local',
      resume: false,
      parent: toSessionID('s-ghost'),
    },
    ctx.daemon,
  );

  await expect(spawned).rejects.toMatchObject({
    code: 'no_such_session',
    message: "no session 's-ghost'",
  });
});

test('it checks what the caller may spawn before it reads a skill folder', async () => {
  const ctx = await setupTest({
    adapter: buildStubHarnessAdapter(),
    target: buildMockExecutionTarget({
      id: 'local',
      identity: 'local-pty:test',
      provider: buildStubMemoryProvider({ kind: 'local-pty' }),
    }),
  });

  const requireSkills = mock<DaemonContext['requireSkills']>();

  const spawned = ctx.requests.applySpawn(
    {
      cwd: ctx.directory,
      name: 'builder',
      prompt: '',
      cols: 100,
      rows: 30,
      resume: false,
      skills: ['/srv/skills/absent'],
    },
    {
      ...ctx.daemon,
      requireSkills,
      isInTargetSkillsRoots: () => false,
      requireGrantedSpawn: (spawn) => {
        throw new AtcError('unauthorized', `skills outside: ${spawn.hasSkillsOutsideRoots}`);
      },
    },
  );

  await expect(spawned).rejects.toMatchObject({
    code: 'unauthorized',
    message: 'skills outside: true',
  });

  expect(requireSkills).not.toHaveBeenCalled();
});

test.each([
  ['a claimed session in reach', { callerSession: toSessionID('s-caller') }, true, 's-caller'],
  ['no session for a claim out of reach', { callerSession: toSessionID('s-caller') }, false, null],
  [
    'the session the daemon identified, whatever its reach',
    { callerSession: toSessionID('s-caller'), peerSession: toSessionID('s-caller') },
    false,
    's-caller',
  ],
])('it records %s as the spawner', async (_label, identity, isVisible, expected) => {
  const ctx = await setupTest({
    adapter: buildStubHarnessAdapter(),
    target: buildMockExecutionTarget({
      id: 'local',
      identity: 'local-pty:test',
      provider: buildStubMemoryProvider({ kind: 'local-pty' }),
    }),
  });

  await ctx
    .buildRequests(identity)
    .applySpawn(
      { cwd: ctx.directory, name: 'builder', prompt: '', cols: 100, rows: 30, resume: false },
      { ...ctx.daemon, isSessionVisible: (id) => isVisible || id !== 's-caller' },
    );

  expect(ctx.manager.sessions.map((session): string | null => session.spawner)).toStrictEqual([
    expected,
  ]);
});
