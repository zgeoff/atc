import { expect, mock, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toAgentID } from '@atc/core';
import type { AgentAdapter, GuestPaths } from '@atc/plugin-api';
import { EffectRemainsError } from '@atc/plugin-api';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { createBackgroundWork, systemClock } from '@zgeoff/std';
import { registerTestCleanup, updateEnv } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createAuthSetup } from '../auth/create-auth-setup';
import { createRuntimeAuthBinder } from '../auth/create-runtime-auth-binder';
import type { ExecutionTarget } from '../fleet/build-execution-targets';
import { createSessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubBrokeredGatewayAdapter } from '../test-utils/build-stub-brokered-gateway-adapter';
import { buildStubCredentialBroker } from '../test-utils/build-stub-credential-broker';
import { buildStubCredentialRouter } from '../test-utils/build-stub-credential-router';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createHostDirClaims } from './create-host-dir-claims';
import { createPublishedRecords } from './create-published-records';
import { createSessionHarnesses } from './create-session-harnesses';
import { createSessionKiller } from './create-session-killer';
import { createSessionRegistry } from './create-session-registry';
import { createSessionSpawner } from './create-session-spawner';
import { createSpawnRollback } from './create-spawn-rollback';
import { runSpawnSteps } from './run-spawn-steps';
import type { SpawnStepName, SpawnStepRunner } from './run-spawn-steps';
import type { SessionCallbacks } from './session-callbacks';

interface SetupTestConfig {
  readonly adapters: readonly AgentAdapter[];
  readonly targets: readonly ExecutionTarget[];
  readonly runSteps?: SpawnStepRunner;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-session-spawner-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const records = createPublishedRecords({
    store,
    daemonID: store.daemonID,
    localDir: join(temporaryDirectory.path, 'records'),
    ghBin: 'gh',
    now: () => 0,
  });

  const authBinder = createRuntimeAuthBinder(store, []);
  const stopMessageBridge = mock(() => Promise.resolve());

  const startMessageBridge = mock<SessionCallbacks['startMessageBridge']>(() =>
    Promise.resolve(null),
  );

  const onBoot = mock<() => void>();

  const callbacks: SessionCallbacks = {
    onOutput: mock<() => void>(),
    onChange: mock<() => void>(),
    onBoot,
    onRelay: mock<() => void>(),
    onEvent: mock<() => void>(),
    onProcessEnded: mock<() => void>(),
    startMessageBridge,
    stopMessageBridge,
    log: mock<() => void>(),
    background: createBackgroundWork({ onError: console.error }),
    now: () => 0,
    getClock: () => systemClock,
    getReporterSocketPath: () => join(temporaryDirectory.path, 'reporter.sock'),
    findAuthBinder: () => authBinder,
    findRecords: () => records,
  };

  const registry = createSessionRegistry({
    fallback: null,
    adapters: config.adapters,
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

  const claims = createHostDirClaims({ registry });
  const restarts = { stopRestart: () => Promise.resolve(false) };

  const killer = createSessionKiller({
    registry,
    fleet,
    callbacks,
    restarts,
    sleeper: { trySleep: () => Promise.resolve() },
    readExitWaitMs: () => 1000,
  });

  const harnesses = createSessionHarnesses({ registry, fleet, killer, callbacks });
  const rollback = createSpawnRollback({ registry, fleet, claims, harnesses, callbacks });

  const auth = createAuthSetup({
    registry,
    fleet,
    claims,
    harnesses,
    rollback,
    store,
    callbacks,
    legacyBrokerPlaceholders: [],
  });

  const spawner = createSessionSpawner({
    registry,
    fleet,
    claims,
    harnesses,
    rollback,
    auth,
    callbacks,
    runSteps: config.runSteps ?? runSpawnSteps,
  });

  return {
    directory: temporaryDirectory.path,
    recordsDir: join(temporaryDirectory.path, 'records'),
    store,
    callbacks,
    startMessageBridge,
    stopMessageBridge,
    onBoot,
    registry,
    claims,
    rollback,
    spawner,
    auth,
    authBinder,
  };
}

test('it lists a running session and starts its harness on the local target', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
  });

  expect(ctx.registry.sessions).toMatchObject([
    { name: 'work', cwd: ctx.directory, state: 'working' },
  ]);

  expect(provider.harnesses).toHaveLength(1);

  expect(provider.harnesses[0]?.spec).toMatchObject({
    env: { ATC_SESSION_ID: session.id },
    cols: 120,
    rows: 40,
  });

  expect(ctx.callbacks.onEvent).toHaveBeenCalledExactlyOnceWith('added', session);
});

test('it starts an agent that takes a session id under an id it picked, and records that id for its logs', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });

  const ctx = await setupTest({
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
  });

  const launched = adapter.spawns[0]?.opts.launchSessionID;

  expect(launched).toBeString();
  expect(session.logAgentSessionID).toBe(launched);
});

test('it leaves the log session of a fresh headless spawn to the agent, which picks its own id', async () => {
  const headless = buildStubHeadlessTurns();

  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    startProcess: headless.startProcess,
  });

  const adapter = {
    ...buildStubHarnessAdapter({ takesSessionID: true }),
    headless: headless.headless,
  };

  const ctx = await setupTest({
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: 'review the diff',
    cols: 120,
    rows: 40,
    mode: 'headless',
  });

  expect(session.logAgentSessionID).toBeUndefined();
});

test('it records the session it resumes as the one whose logs it reads', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });
  const resumed = toAgentSessionID('a-resumed');

  const ctx = await setupTest({
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
    resume: resumed,
  });

  expect(adapter.spawns[0]?.opts.launchSessionID).toBeUndefined();
  expect(session.logAgentSessionID).toBe(resumed);
});

test('it starts a picker launch of an agent that takes a session id under an id it picked, and records that id for its logs', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });

  const ctx = await setupTest({
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
    resume: true,
  });

  const launched = adapter.spawns[0]?.opts.launchSessionID;

  expect(launched).toBeString();
  expect(session.logAgentSessionID).toBe(launched);
});

test('it records no session for the logs of an agent that takes no session id when it resumes one', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const adapter = buildStubHarnessAdapter();

  const ctx = await setupTest({
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
    resume: toAgentSessionID('a-resumed'),
  });

  expect(session.logAgentSessionID).toBeUndefined();
});

test('it records no session for the logs of an agent that takes no session id', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const adapter = buildStubHarnessAdapter();

  const ctx = await setupTest({
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
  });

  expect(adapter.spawns[0]?.opts.launchSessionID).toBeUndefined();
  expect(session.logAgentSessionID).toBeUndefined();
});

test('it points the hooks of a session it starts at the reporter socket the daemon listens on', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  await ctx.spawner.spawn({ cwd: ctx.directory, name: 'work', prompt: '', cols: 120, rows: 40 });

  expect(provider.harnesses[0]?.spec.env['ATC_SOCKET']).toBe(join(ctx.directory, 'reporter.sock'));
});

test("it tags a local session's telemetry with its ID after the daemon's resource attributes", async () => {
  updateEnv('OTEL_RESOURCE_ATTRIBUTES', 'service.namespace=lab');

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
  });

  expect(provider.harnesses[0]?.spec.env['OTEL_RESOURCE_ATTRIBUTES']).toBe(
    `service.namespace=lab,atc.session.id=${session.id}`,
  );
});

test("it tags the environment of a local session's message bridge with the session ID", async () => {
  updateEnv('OTEL_RESOURCE_ATTRIBUTES', 'service.namespace=lab');

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
  });

  expect(ctx.startMessageBridge.mock.calls[0]?.[0].env['OTEL_RESOURCE_ATTRIBUTES']).toBe(
    `service.namespace=lab,atc.session.id=${session.id}`,
  );
});

test('it gives a session the agent session its message bridge opened before any hook reports one', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.startMessageBridge.mockImplementationOnce(() =>
    Promise.resolve({
      bin: 'codex',
      args: ['resume', 'thread-1'],
      agentSessionID: toAgentSessionID('thread-1'),
    }),
  );

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
  });

  expect(session.agentSessionID).toBe(toAgentSessionID('thread-1'));
});

test('it saves the agent session a message bridge opened in place of the one it was asked to resume', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.startMessageBridge.mockImplementationOnce(() =>
    Promise.resolve({
      bin: 'codex',
      args: ['resume', 'thread-2'],
      agentSessionID: toAgentSessionID('thread-2'),
    }),
  );

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
    resume: toAgentSessionID('thread-1'),
  });

  expect(session.agentSessionID).toBe(toAgentSessionID('thread-2'));
});

test("it tags a remote session's telemetry with its ID alone, without the daemon's resource attributes", async () => {
  updateEnv('OTEL_RESOURCE_ATTRIBUTES', 'service.namespace=lab');

  const directory = createTempDir('atc-session-spawner-guest-').path;

  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    guest: { directory, atc: null },
  });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    target: 'far',
  });

  expect(provider.harnesses[0]?.spec.env['OTEL_RESOURCE_ATTRIBUTES']).toBe(
    `atc.session.id=${session.id}`,
  );
});

test('it refuses a remote spawn on a provider that cannot carry the session bridge, before it readies a host', async () => {
  const directory = createTempDir('atc-session-spawner-guest-').path;

  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    capabilities: { relay: false },
    guest: { directory, atc: null },
  });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    target: 'far',
  });

  await expect(spawned).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'no_session_bridge' },
  });

  expect(provider.prepared).toStrictEqual([]);
});

test('it launches a routed session at revision 1 with no binding, admission or recorded revision', async () => {
  const directory = createTempDir('atc-session-spawner-routed-').path;
  const stub = buildStubCredentialRouter();
  const planned: GuestPaths[] = [];

  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    credentials: { kind: 'routed', router: stub.router },
    guest: { directory, atc: '/opt/atc/bin/atc' },
  });

  const adapter = buildStubBrokeredGatewayAdapter();

  const ctx = await setupTest({
    adapters: [
      {
        ...adapter,
        planGuestSpawn: (opts, guest) => {
          planned.push(guest);

          return adapter.planGuestSpawn?.(opts, guest) ?? null;
        },
      },
    ],
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    agent: 'glm',
    target: 'far',
  });

  expect(planned[0]?.auth).toStrictEqual({
    revision: 1,
    env: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
    profileEnv: {},
    routes: { glm: 'https://route.example/glm' },
  });

  expect(stub.verified).toStrictEqual([['glm']]);

  const binding = await ctx.authBinder.readBinding(session.hostKey);

  expect(binding).toBeNull();
  expect(session.authRevision).toBeUndefined();
  expect(provider.harnesses[0]?.spec.requireBroker).toBeUndefined();
  expect(provider.harnesses[0]?.spec.admit).toBeUndefined();
});

test('it refuses a routed launch whose routes do not verify before it readies a host', async () => {
  const directory = createTempDir('atc-session-spawner-routed-').path;
  const stub = buildStubCredentialRouter();

  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    credentials: {
      kind: 'routed',
      router: { ...stub.router, verifyRoutes: () => Promise.reject(new Error('no route')) },
    },
    guest: { directory, atc: '/opt/atc/bin/atc' },
  });

  const ctx = await setupTest({
    adapters: [buildStubBrokeredGatewayAdapter()],
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    agent: 'glm',
    target: 'far',
  });

  await expect(spawned).rejects.toThrowWithMessage(Error, 'no route');

  expect(provider.prepared).toStrictEqual([]);
});

test('it refuses to revoke or rebind the auth of a routed host', async () => {
  const directory = createTempDir('atc-session-spawner-routed-').path;

  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    credentials: { kind: 'routed', router: buildStubCredentialRouter().router },
    guest: { directory, atc: '/opt/atc/bin/atc' },
  });

  const ctx = await setupTest({
    adapters: [buildStubBrokeredGatewayAdapter()],
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    agent: 'glm',
    target: 'far',
  });

  const expected = { code: 'unsupported_operation', data: { problem: 'routed_auth' } };

  await expect(ctx.auth.revokeAuth(session.id)).rejects.toMatchObject(expected);
  await expect(ctx.auth.updateAuth(session.id)).rejects.toMatchObject(expected);
});

test('it boots a session before output its harness writes at once can reach it', async () => {
  const booted: number[] = [];

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',

        provider: buildStubMemoryProvider({
          kind: 'local-pty',
          onSpawn: () => {
            queueMicrotask(() => {
              booted.push(ctx.onBoot.mock.calls.length);
            });
          },
        }),
      }),
    ],
  });

  await ctx.spawner.spawn({ cwd: ctx.directory, name: 'work', prompt: '', cols: 80, rows: 24 });

  expect(booted).toStrictEqual([1]);
});

test('it kills the harness and unlists the session when booting it throws', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.onBoot.mockImplementation(() => {
    throw new Error('the screen could not be built');
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await spawned.catch(() => null);

  const stored = await ctx.store.loadFleet();

  await expect(spawned).rejects.toThrowWithMessage(Error, 'the screen could not be built');

  expect(provider.harnesses[0]?.readExit()).toStrictEqual({ exitCode: 0 });
  expect(ctx.registry.sessions).toStrictEqual([]);
  expect(stored).toStrictEqual([]);
});

test('it rejects a spawn of an agent no adapter is registered for', async () => {
  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    agent: 'zai',
  });

  await expect(spawned).rejects.toThrowWithMessage(Error, "no adapter for agent 'zai'");

  expect(ctx.registry.sessions).toStrictEqual([]);
});

test('it rejects a spawn that trusts a cloned workspace without a workspace source', async () => {
  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    overrides: {
      trustClonedWorkspace: true,
    },
  });

  await expect(spawned).rejects.toMatchObject({ code: 'bad_args' });

  expect(ctx.registry.sessions).toStrictEqual([]);
});

test('it takes clone trust for a brokered agent on a remote target that can trust a clone', async () => {
  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    credentials: { kind: 'broker', broker: buildStubCredentialBroker(), rebindChangedAuth: false },
    guestWorkspaceTrust: true,
  });

  const ctx = await setupTest({
    adapters: [{ ...buildStubBrokeredGatewayAdapter(), planGuestWorkspaceTrust: () => ({}) }],
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],

    runSteps: () => Promise.reject(new Error('the spawn steps started')),
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'clone',
    prompt: '',
    cols: 80,
    rows: 24,
    agent: 'glm',
    overrides: { trustClonedWorkspace: true },
    id: toSessionID('s-trust'),
    target: 'far',
    materialize: () => Promise.resolve(null),
  });

  await expect(spawned).rejects.toThrowWithMessage(Error, 'the spawn steps started');
});

test.each([
  ['false', { guestWorkspaceTrust: false }],
  ['absent', {}],
])(
  'it refuses clone trust for a brokered agent on a remote target whose trust flag is %s',
  async (_label, flags) => {
    const provider = buildStubMemoryProvider({
      kind: 'cloud',
      remote: true,
      credentials: {
        kind: 'broker',
        broker: buildStubCredentialBroker(),
        rebindChangedAuth: false,
      },
      ...flags,
    });

    const ctx = await setupTest({
      adapters: [{ ...buildStubBrokeredGatewayAdapter(), planGuestWorkspaceTrust: () => ({}) }],
      targets: [
        buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
      ],
      runSteps: () => Promise.reject(new Error('the spawn steps started')),
    });

    const spawned = ctx.spawner.spawn({
      cwd: ctx.directory,
      name: 'clone',
      prompt: '',
      cols: 80,
      rows: 24,
      agent: 'glm',
      overrides: { trustClonedWorkspace: true },
      id: toSessionID('s-trust'),
      target: 'far',
      materialize: () => Promise.resolve(null),
    });

    await expect(spawned).rejects.toMatchObject({ code: 'unsupported' });
  },
);

test('it refuses atc access to an agent that takes no atc MCP server on a remote target', async () => {
  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'far',
        kind: 'cloud',
        identity: 'cloud:test',
        provider: buildStubMemoryProvider({ kind: 'cloud', remote: true }),
      }),
    ],
    runSteps: () => Promise.reject(new Error('the spawn steps started')),
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    target: 'far',
    atcAccess: ['read'],
  });

  await expect(spawned).rejects.toMatchObject({
    code: 'bad_args',
    message:
      "agent 'claude' takes no atc MCP server on a remote target, so it cannot take atcAccess",
  });
});

test('it starts the spawn steps for atc access to an agent that takes an atc MCP server on a remote target', async () => {
  const ctx = await setupTest({
    adapters: [{ ...buildStubHarnessAdapter(), takesAtcMCP: true }],
    targets: [
      buildMockExecutionTarget({
        id: 'far',
        kind: 'cloud',
        identity: 'cloud:test',
        provider: buildStubMemoryProvider({ kind: 'cloud', remote: true }),
      }),
    ],
    runSteps: () => Promise.reject(new Error('the spawn steps started')),
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    target: 'far',
    atcAccess: ['read'],
  });

  await expect(spawned).rejects.toThrowWithMessage(Error, 'the spawn steps started');
});

test('it rejects a spawn whose harness its provider cannot start and lists nothing', async () => {
  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    onSpawn: () => {
      throw new Error('harness refused');
    },
  });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await expect(spawned).rejects.toThrowWithMessage(Error, 'harness refused');

  expect(ctx.registry.sessions).toStrictEqual([]);
});

test('it drops the stored record of a spawn whose record copy fails to land', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  writeFileSync(ctx.recordsDir, 'in the way');

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    id: toSessionID('s-copy'),
  });

  await spawned.catch(() => null);

  const stored = await ctx.store.readPublishedRecord(toSessionID('s-copy'));

  await expect(spawned).rejects.toThrow();

  expect(stored).toBeNull();
  expect(ctx.registry.sessions).toStrictEqual([]);
});

test('it starts a spawn into the directory of an earlier spawn whose harness failed', async () => {
  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    onSpawn: mock<() => void>().mockImplementationOnce(() => {
      throw new Error('harness refused');
    }),
  });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  await ctx.spawner
    .spawn({ cwd: ctx.directory, name: 'first', prompt: '', cols: 80, rows: 24 })
    .catch(() => null);

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'second',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  expect(ctx.registry.sessions).toStrictEqual([session]);
  expect(provider.harnesses).toHaveLength(1);
});

test('it gives a sub-session on a target without host lifecycle a host of its own', async () => {
  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-parent'),
      state: 'working',
      target: 'local',
      targetIdentity: 'local-pty:test',
      hostKey: toSessionID('s-parent'),
    }),
  );

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'child',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: toSessionID('s-parent'),
    id: toSessionID('s-child'),
  });

  expect(session.hostKey).toBe(toSessionID('s-child'));
});

test("it runs a sub-session on its parent's host on a target with host lifecycle", async () => {
  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'remote-vm',
        identity: 'remote-vm:test',
        provider: buildStubMemoryProvider({
          kind: 'remote-vm',
          capabilities: { suspend: true, destroy: true },
        }),
      }),
    ],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-parent'),
      state: 'working',
      target: 'remote-vm',
      targetIdentity: 'remote-vm:test',
      hostKey: toSessionID('s-parent-host'),
    }),
  );

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'child',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: toSessionID('s-parent'),
    id: toSessionID('s-child'),
    target: 'remote-vm',
  });

  expect(session.hostKey).toBe(toSessionID('s-parent-host'));
});

test.each([
  {
    failing: 'claim',
    undone: [],
    trustRemovals: 0,
    bridgeStops: 0,
    cloneKept: true,
    started: 0,
  },
  {
    failing: 'workspace',
    undone: ['claim'],
    trustRemovals: 0,
    bridgeStops: 0,
    cloneKept: true,
    started: 0,
  },
  {
    failing: 'host',
    undone: ['claim'],
    trustRemovals: 0,
    bridgeStops: 0,
    cloneKept: true,
    started: 0,
  },
  {
    failing: 'trust',
    undone: ['workspace', 'host', 'claim'],
    trustRemovals: 0,
    bridgeStops: 0,
    cloneKept: false,
    started: 0,
  },
  {
    failing: 'record',
    undone: ['trust', 'workspace', 'host', 'claim'],
    trustRemovals: 1,
    bridgeStops: 0,
    cloneKept: false,
    started: 0,
  },
  {
    failing: 'reach',
    undone: ['record', 'trust', 'workspace', 'host', 'claim'],
    trustRemovals: 1,
    bridgeStops: 0,
    cloneKept: false,
    started: 0,
  },
  {
    failing: 'bridge',
    undone: ['record', 'trust', 'workspace', 'host', 'claim'],
    trustRemovals: 1,
    bridgeStops: 0,
    cloneKept: false,
    started: 0,
  },
  {
    failing: 'harness',
    undone: ['bridge', 'record', 'trust', 'workspace', 'host', 'claim'],
    trustRemovals: 1,
    bridgeStops: 1,
    cloneKept: false,
    started: 0,
  },
  {
    failing: 'list',
    undone: ['harness', 'bridge', 'record', 'trust', 'workspace', 'host', 'claim'],
    trustRemovals: 1,
    bridgeStops: 1,
    cloneKept: false,
    started: 1,
  },
  {
    failing: 'harness-start',
    undone: ['harness', 'bridge', 'record', 'trust', 'workspace', 'host', 'claim'],
    trustRemovals: 1,
    bridgeStops: 1,
    cloneKept: false,
    started: 1,
  },
  {
    failing: 'answer',
    undone: ['harness', 'bridge', 'record', 'trust', 'workspace', 'host', 'claim'],
    trustRemovals: 1,
    bridgeStops: 1,
    cloneKept: false,
    started: 1,
  },
] as const)(
  'it undoes every step before a failed $failing step, last step first, and leaves nothing running',
  async (scenario) => {
    const provider = buildStubMemoryProvider({ kind: 'local-pty', runCommand: runLocalCommand });
    const removeTrust = mock(() => Promise.resolve());
    const ran: SpawnStepName[] = [];

    const ctx = await setupTest({
      adapters: [
        {
          ...buildStubHarnessAdapter(),
          updateLocalWorkspaceTrust: () => Promise.resolve(removeTrust),
        },
      ],
      targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],

      runSteps: (id, body) =>
        runSpawnSteps(id, (steps) =>
          body({
            run: (name, run, undo) =>
              name === scenario.failing
                ? Promise.reject(new Error(`the ${name} step refused`))
                : steps.run(name, run, async (result, failure) => {
                    if (undo !== undefined) {
                      ran.push(name);

                      await undo(result, failure);
                    }
                  }),
            runNow: (name, run, undo) =>
              steps.runNow(
                name,
                () => {
                  if (name === scenario.failing) {
                    throw new Error(`the ${name} step refused`);
                  }

                  return run();
                },
                async (result, failure) => {
                  if (undo !== undefined) {
                    ran.push(name);

                    await undo(result, failure);
                  }
                },
              ),
          }),
        ),
    });

    const id = toSessionID('s-steps');

    mkdirSync(join(ctx.directory, 'clone'));

    const spawned = ctx.spawner.spawn({
      cwd: join(ctx.directory, 'clone'),
      name: 'clone',
      prompt: '',
      cols: 80,
      rows: 24,
      overrides: { trustClonedWorkspace: true },
      id,
      target: 'local',
      materialize: async (host) => {
        await host.readyHost(1);

        return {
          workspace: {
            repoURL: 'https://example.test/harbor.git',
            sha: 'a1b2c3d',
            materializedAt: 0,
          },
          branch: 'main',
          withheldEnv: [],
        };
      },
      answer: () => {},
    });

    await spawned.catch(() => null);

    const stored = await ctx.store.loadFleet();

    await expect(spawned).rejects.toThrowWithMessage(Error, `the ${scenario.failing} step refused`);

    expect(ran).toStrictEqual([...scenario.undone]);
    expect(ctx.registry.sessions).toStrictEqual([]);
    expect(stored).toStrictEqual([]);
    expect(provider.harnesses).toHaveLength(scenario.started);
    expect(provider.harnesses.map((harness) => harness.readExit())).not.toContain(null);
    expect(removeTrust).toHaveBeenCalledTimes(scenario.trustRemovals);
    expect(ctx.stopMessageBridge).toHaveBeenCalledTimes(scenario.bridgeStops);
    expect(existsSync(join(ctx.directory, 'clone'))).toBe(scenario.cloneKept);
    expect(ctx.claims.reservations.has(id)).toBeFalse();
    expect(ctx.rollback.rollingBack.has(id)).toBeFalse();
    expect(existsSync(join(ctx.recordsDir, 's-steps.json'))).toBeFalse();
  },
);

test("it holds a local workspace spawn's landing from before its clone until the session lists", async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty', runCommand: runLocalCommand });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const id = toSessionID('s-landing');
  const cwd = join(ctx.directory, 'clone');
  const held: unknown[] = [];

  await ctx.spawner.spawn({
    cwd,
    name: 'clone',
    prompt: '',
    cols: 80,
    rows: 24,
    id,
    target: 'local',
    materialize: async (host) => {
      await host.readyHost(1);

      held.push(ctx.claims.reservations.get(id));

      mkdirSync(cwd);

      return {
        workspace: {
          repoURL: 'https://example.test/harbor.git',
          sha: 'a1b2c3d',
          materializedAt: 0,
        },
        branch: 'main',
        withheldEnv: [],
      };
    },
    answer: () => {},
  });

  expect({ held, listed: ctx.claims.reservations.has(id) }).toStrictEqual({
    held: [{ hostKey: id, target: 'local', directory: cwd, resolved: null, kind: 'plain' }],
    listed: false,
  });
});

test('it stops the unwind at an undo that fails and throws that the spawn may still stand', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.stopMessageBridge.mockImplementation(() => Promise.reject(new Error('bridge wedged')));

  const spawned = ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'stuck',
    prompt: '',
    cols: 80,
    rows: 24,
    id: toSessionID('s-stuck'),
    answer: () => {
      throw new Error('the answer could not be built');
    },
  });

  await expect(spawned).rejects.toThrowWithMessage(
    EffectRemainsError,
    'spawn of session s-stuck failed and taking back its bridge step failed too',
  );

  expect(ctx.registry.sessions).toStrictEqual([]);
});

test.each([
  ['session', 'another repo', 'acme/gadgets', { message: 'the spawn steps started' }],
  [
    'session',
    'a same-named repo of another owner',
    'other/widgets',
    { message: 'the spawn steps started' },
  ],
  ['session', 'the same repo', 'acme/widgets', { code: 'auth_binding_mismatch' }],
  ['session', 'no workspace source', undefined, { code: 'auth_binding_mismatch' }],
  ['all', 'a repo of another owner', 'other/widgets', { message: 'the spawn steps started' }],
  ['all', 'another repo of the same owner', 'acme/gadgets', { code: 'auth_binding_mismatch' }],
  ['all', 'no workspace source', undefined, { code: 'auth_binding_mismatch' }],
] as const)(
  "it gives a sub-session whose github-app profile's repos is %s its parent's host only for %s",
  async (repos, _label, repo, refusal) => {
    const provider = buildStubMemoryProvider({
      kind: 'remote-vm',
      remote: true,
      capabilities: { suspend: true, destroy: true },
      credentials: {
        kind: 'broker',
        broker: buildStubCredentialBroker(),
        rebindChangedAuth: false,
      },
    });

    const adapter = {
      ...buildStubBrokeredGatewayAdapter(),
      findAuthSelection: () => ({
        brokerRequired: true,
        gateway: {
          id: toAgentID('glm'),
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: { profiles: ['github-build'], placeholderEnv: {} },
        },
        profiles: new Map([
          [
            'github-build',
            {
              name: 'github-build',
              secret: 'gh-build',
              kind: 'github-app',
              repos,
              env: {},
              dependencies: [],
            } as const,
          ],
        ]),
      }),
    };

    const ctx = await setupTest({
      adapters: [adapter],
      targets: [
        buildMockExecutionTarget({
          id: 'remote-vm',
          kind: 'remote-vm',
          identity: 'remote-vm:test',
          provider,
        }),
      ],
      runSteps: () => Promise.reject(new Error('the spawn steps started')),
    });

    ctx.registry.sessions.push(
      buildMockSession({
        id: toSessionID('s-parent'),
        state: 'working',
        agent: 'glm',
        target: 'remote-vm',
        targetIdentity: 'remote-vm:test',
        hostKey: toSessionID('s-parent'),
        workspace: {
          repoURL: 'https://github.com/acme/widgets.git',
          sha: 'a'.repeat(40),
          materializedAt: 1,
        },
      }),
    );

    const spawned = ctx.spawner.spawn({
      cwd: ctx.directory,
      name: 'child',
      prompt: '',
      cols: 80,
      rows: 24,
      agent: 'glm',
      parent: toSessionID('s-parent'),
      id: toSessionID('s-child'),
      target: 'remote-vm',
      repo,
    });

    await expect(spawned).rejects.toMatchObject(refusal);
  },
);

test("it binds no log when a session with atc access has its spawn resume the owner's conversation", async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });

  const ctx = await setupTest({
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.sessions.push(
    buildMockSession({
      id: toSessionID('s-owner'),
      agentSessionID: toAgentSessionID('a-owner'),
      logAgentSessionID: toAgentSessionID('a-owner'),
    }),
    buildMockSession({
      id: toSessionID('s-holder'),
      atcAccess: ['spawn', 'transcript'],
      agentSessionID: toAgentSessionID('a-owner'),
      logAgentSessionID: toAgentSessionID('a-holder'),
    }),
  );

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 120,
    rows: 40,
    spawner: toSessionID('s-holder'),
    resume: toAgentSessionID('a-owner'),
  });

  expect(session.agentSessionID).toBe(toAgentSessionID('a-owner'));
  expect(session.logAgentSessionID).toBeUndefined();
});

test.each([
  ['no log from the picker', true, undefined],
  ['the log of the conversation it names', toAgentSessionID('a-old'), toAgentSessionID('a-old')],
])('it binds to a session with atc access of its own %s', async (_label, resume, bound) => {
  const directory = createTempDir('atc-session-spawner-guest-').path;

  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    guest: { directory, atc: null },
  });

  const ctx = await setupTest({
    adapters: [{ ...buildStubHarnessAdapter({ takesSessionID: true }), takesAtcMCP: true }],
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],
  });

  const session = await ctx.spawner.spawn({
    cwd: ctx.directory,
    name: 'work',
    prompt: '',
    cols: 80,
    rows: 24,
    target: 'far',
    atcAccess: ['transcript'],
    resume,
  });

  expect(session.logAgentSessionID).toBe(bound);
});
