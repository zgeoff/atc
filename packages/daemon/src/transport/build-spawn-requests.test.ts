import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAdapter } from '@atc/plugin-api';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toDaemonID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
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
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { buildSpawnRequests } from './build-spawn-requests';
import { createIdempotencyLedger } from './create-idempotency-ledger';

interface SetupConfig {
  readonly adapter: AgentAdapter;
  readonly target: ExecutionTarget;
}

async function setupTest(config: SetupConfig) {
  const temporaryDirectory = createTempDir('atc-spawn-requests-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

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
    turns: { addTurn: () => Promise.reject(new Error('a terminal spawn queues no turn')) },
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

  const requests = buildSpawnRequests({
    ctx: daemon,
    client: { sendOutput: () => {}, sendEvent: () => {} },
    identity: { principal: null, callerSession: null, peerSession: null, helloClient: 'test' },
  });

  return { directory: temporaryDirectory.path, daemon, requests };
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

    await spawned.catch(() => null);

    expect(spawned).rejects.toMatchObject({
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

  expect(spawned).rejects.toMatchObject({
    code: 'no_such_session',
    message: "no session 's-ghost'",
  });
});
