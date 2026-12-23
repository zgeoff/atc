import { expect, mock, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAdapter, SpawnPlan } from '@atc/plugin-api';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { createBackgroundWork, systemClock } from '@zgeoff/std';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildAuthBinding } from '../auth/build-auth-binding';
import { createAuthSetup } from '../auth/create-auth-setup';
import { createRuntimeAuthBinder } from '../auth/create-runtime-auth-binder';
import type { ExecutionTarget } from '../fleet/build-execution-targets';
import { createSessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubBinderBroker } from '../test-utils/build-stub-binder-broker';
import { buildStubBrokeredGatewayAdapter } from '../test-utils/build-stub-brokered-gateway-adapter';
import { buildStubGuestFilesProvider } from '../test-utils/build-stub-guest-files-provider';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { applySessionState } from './apply-session-state';
import { createHarnessFates } from './create-harness-fates';
import { createHostDirClaims } from './create-host-dir-claims';
import { createSessionAdopter } from './create-session-adopter';
import { createSessionHarnesses } from './create-session-harnesses';
import { createSessionKiller } from './create-session-killer';
import { createSessionRegistry } from './create-session-registry';
import { createSpawnRollback } from './create-spawn-rollback';
import type { SessionCallbacks } from './session-callbacks';

interface SetupTestConfig {
  readonly targets: readonly ExecutionTarget[];
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-session-adopter-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const authBinder = createRuntimeAuthBinder(store, []);

  const startMessageBridge = mock<SessionCallbacks['startMessageBridge']>(() =>
    Promise.resolve(null),
  );

  const stopMessageBridge = mock<SessionCallbacks['stopMessageBridge']>(() => Promise.resolve());

  const callbacks: SessionCallbacks = {
    onOutput: mock<() => void>(),
    onChange: mock<() => void>(),
    onBoot: mock<() => void>(),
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

  const claims = createHostDirClaims({ registry });
  const restarts = { stopRestart: (id: SessionID) => adopter.stopRestart(id) };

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

  const fates = createHarnessFates({ registry, callbacks });

  const adopter = createSessionAdopter({
    registry,
    fleet,
    harnesses,
    rollback,
    auth,
    fates,
    callbacks,
  });

  return {
    directory: temporaryDirectory.path,
    callbacks,
    authBinder,
    startMessageBridge,
    stopMessageBridge,
    registry,
    adopter,
    kill: (id: SessionID) => killer.kill(id, true),
  };
}

test('it never revives a restored entry whose agent id is unregistered as another agent', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-z-1'),
    name: 'glm work',
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    lastMsg: "no adapter for 'zai'",
    agentSessionID: toAgentSessionID('z-1'),
    agent: 'zai',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  const adopted = await ctx.adopter.adoptTerminal(session.id, 80, 24);

  expect(adopted).toBeNull();
});

test("it tags the harness of a resumed local session with its ID after the daemon's resource attributes", async () => {
  updateEnv('OTEL_RESOURCE_ATTRIBUTES', 'service.namespace=lab');

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-2'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('c-2'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  expect(provider.harnesses[0]?.spec.env?.['OTEL_RESOURCE_ATTRIBUTES']).toBe(
    'service.namespace=lab,atc.session.id=s-c-2',
  );
});

test("it tags the message bridge of a resumed local session with its ID after the daemon's resource attributes", async () => {
  updateEnv('OTEL_RESOURCE_ATTRIBUTES', 'service.namespace=lab');

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-2'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('c-2'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  expect(ctx.startMessageBridge.mock.calls[0]?.[0].env?.['OTEL_RESOURCE_ATTRIBUTES']).toBe(
    'service.namespace=lab,atc.session.id=s-c-2',
  );
});

test('it starts a harness that resumes the agent session of a session without a terminal', async () => {
  const adapter = buildStubHarnessAdapter();
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  const adopted = await ctx.adopter.adoptTerminal(session.id, 100, 30);

  expect(adapter.spawns).toStrictEqual([
    { opts: { prompt: '', resume: toAgentSessionID('c-1') }, session: toSessionID('s-c-1') },
  ]);

  expect(provider.harnesses).toHaveLength(1);

  expect(provider.harnesses[0]?.spec).toMatchObject({
    session: toSessionID('s-c-1'),
    host: toSessionID('s-c-1'),
    bin: 'stub-harness',
    args: [],
    cwd: ctx.directory,
    env: { ATC_SESSION_ID: 's-c-1' },
    withheldEnv: [],
    cols: 100,
    rows: 30,
  });

  expect(provider.harnesses[0]?.spec.env).toContainAllKeys([
    'ATC_SESSION_ID',
    'ATC_SOCKET',
    'OTEL_RESOURCE_ATTRIBUTES',
  ]);

  expect(provider.harnesses[0]?.spec.env['ATC_SOCKET']).toBe(join(ctx.directory, 'reporter.sock'));
  expect(provider.harnesses[0]?.spec.onRelay).toBeFunction();
  expect(adopted).toMatchObject({ mode: 'pty', state: 'working', lastMsg: 'revived' });
  expect(adopted?.pty).toBe(provider.harnesses[0]);
  expect(ctx.callbacks.onBoot).toHaveBeenCalledExactlyOnceWith(session, 100, 30);
});

test('it gives the launch id to the revive of a session that never took a prompt', async () => {
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  const session = buildMockSession({
    id: toSessionID('s-q-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'done',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('q-1'),
    logAgentSessionID: toAgentSessionID('q-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  expect(adapter.spawns[0]?.opts).toStrictEqual({
    prompt: '',
    resume: toAgentSessionID('q-1'),
    launchSessionID: toAgentSessionID('q-1'),
  });
});

test('it only resumes a session that was spawned with a prompt', async () => {
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  const session = buildMockSession({
    id: toSessionID('s-q-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'done',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('q-1'),
    logAgentSessionID: toAgentSessionID('q-1'),
    prompt: 'count the plums',
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  expect(adapter.spawns[0]?.opts).toStrictEqual({ prompt: '', resume: toAgentSessionID('q-1') });
});

test('it only resumes a session that took a prompt in its terminal', async () => {
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  const session = buildMockSession({
    id: toSessionID('s-q-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'done',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('q-1'),
    logAgentSessionID: toAgentSessionID('q-1'),
    lastTurn: 1,
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  expect(adapter.spawns[0]?.opts).toStrictEqual({ prompt: '', resume: toAgentSessionID('q-1') });
});

test('it gives the launch id to the revive of a session whose only turn is an eject handoff that never ran', async () => {
  const adapter = buildStubHarnessAdapter({ takesSessionID: true });
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  const session = buildMockSession({
    id: toSessionID('s-q-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'done',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('q-1'),
    logAgentSessionID: toAgentSessionID('q-1'),
    lastTurn: 1,
    unrunHandoffTurn: 1,
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  expect(adapter.spawns[0]?.opts).toStrictEqual({
    prompt: '',
    resume: toAgentSessionID('q-1'),
    launchSessionID: toAgentSessionID('q-1'),
  });
});

test('it revives as running a restored session that a stop ended before its first terminal', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-idle'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'done',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('c-idle'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.kill(session.id);

  const adopted = await ctx.adopter.adoptTerminal(session.id, 80, 24);

  expect([adopted?.mode, adopted?.state, adopted?.lastMsg]).toStrictEqual([
    'pty',
    'working',
    'revived',
  ]);
});

test('it keeps the agent home the remote host resolves for the revived harness on the session', async () => {
  const adapter: AgentAdapter = {
    ...buildStubHarnessAdapter(),
    agentHomeLocation: { env: 'GROK_HOME', folder: '.grok' },
  };

  const provider = buildStubGuestFilesProvider({
    guestDirectory: '/guest/atc',
    hostDirectory: '/nonexistent',
    harnessStart: { created: true },
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'box', identity: 'remote:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  const session = buildMockSession({
    id: toSessionID('s-g-1'),
    cwd: '/root/work',
    mode: 'headless',
    state: 'working',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('g-1'),
    agent: 'claude',
    target: 'box',
    targetIdentity: 'remote:test',
    agentHome: '/guest/atc/old-home/.grok',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  await waitFor(() => {
    expect(session.agentHome).toBe('/guest/atc/home/.grok');
  });
});

test('it reads the fates of the other sleeping sessions on a host once a revive readies it', async () => {
  const reads: (readonly string[])[] = [];

  const provider = {
    ...buildStubGuestFilesProvider({
      guestDirectory: '/guest/atc',
      hostDirectory: '/nonexistent',
      harnessStart: { created: true },
    }),
    readHarnessFates: (_host: string, sessions: readonly string[]) => {
      reads.push(sessions);

      return Promise.resolve(new Map([[toSessionID('s-sibling'), 'lost' as const]]));
    },
  };

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'box', identity: 'remote:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const revived = buildMockSession({
    id: toSessionID('s-revived'),
    cwd: '/root/work',
    mode: 'headless',
    state: 'exited',
    lastMsg: 'asleep',
    agentSessionID: toAgentSessionID('g-1'),
    agent: 'claude',
    target: 'box',
    targetIdentity: 'remote:test',
    hostKey: toSessionID('s-revived'),
    suspended: true,
  });

  const sibling = buildMockSession({
    id: toSessionID('s-sibling'),
    cwd: '/root/work',
    mode: 'headless',
    state: 'exited',
    lastMsg: 'asleep',
    agentSessionID: toAgentSessionID('g-2'),
    agent: 'claude',
    target: 'box',
    targetIdentity: 'remote:test',
    hostKey: toSessionID('s-revived'),
    suspended: true,
  });

  ctx.registry.sessions.push(revived, sibling);

  await ctx.adopter.adoptTerminal(revived.id, 100, 30);

  await waitFor(() => {
    expect(reads).toStrictEqual([['s-sibling']]);
  });
});

test('it keeps the stored agent home when an unbrokered remote revive attaches to the running process', async () => {
  const adapter: AgentAdapter = {
    ...buildStubHarnessAdapter(),
    agentHomeLocation: { env: 'GROK_HOME', folder: '.grok' },
  };

  const provider = buildStubGuestFilesProvider({
    guestDirectory: '/guest/atc',
    hostDirectory: '/nonexistent',
    harnessStart: { created: false },
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'box', identity: 'remote:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  const session = buildMockSession({
    id: toSessionID('s-g-1'),
    cwd: '/root/work',
    mode: 'headless',
    state: 'working',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('g-1'),
    agent: 'claude',
    target: 'box',
    targetIdentity: 'remote:test',
    agentHome: '/guest/atc/old-home/.grok',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  const adopted = await ctx.adopter.adoptTerminal(session.id, 100, 30);
  const started = await adopted?.pty?.waitForStart?.();

  expect(started).toStrictEqual({ created: false });
  expect(session.agentHome).toBe('/guest/atc/old-home/.grok');
});

test('it restores the saved state of an agent the host kept running when the owner attached before the start settled', async () => {
  const base = buildStubMemoryProvider({ kind: 'local-pty' });
  const start = Promise.withResolvers<{ created: boolean }>();

  const provider = {
    ...base,
    spawnHarness: (spec: Parameters<typeof base.spawnHarness>[0]) => ({
      ...base.spawnHarness(spec),
      waitForStart: () => start.promise,
    }),
  };

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-early'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    lastMsg: 'waiting to restore',
    agentSessionID: toAgentSessionID('c-early'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
    reattachedState: 'working',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 100, 30);

  // the owner attaches, which moves the provisional done to idle
  applySessionState(session, 'idle');

  start.resolve({ created: false });

  await waitFor(() => {
    expect(session.state).toBe('working');
  });
});

test('it starts nothing for a session without an agent session id', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);

  const adopted = await ctx.adopter.adoptTerminal(session.id, 80, 24);

  expect(adopted).toBeNull();
  expect(provider.harnesses).toStrictEqual([]);
});

test('it starts nothing for a session that already has a terminal', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const running = buildStubMemoryProvider().spawnHarness({
    session: toSessionID('s-c-1'),
    host: toSessionID('s-c-1'),
    bin: 'stub-harness',
    args: [],
    cwd: '/work/proj',
    env: {},
    withheldEnv: [],
    cols: 80,
    rows: 24,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    pty: running,
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);

  const adopted = await ctx.adopter.adoptTerminal(session.id, 80, 24);

  expect(adopted).toBeNull();
  expect(provider.harnesses).toStrictEqual([]);
});

test('it starts nothing when the caller withdraws the revive', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);

  const adopted = await ctx.adopter.adoptTerminal(session.id, 80, 24, { canProceed: () => false });

  expect(adopted).toBeNull();
  expect(provider.harnesses).toStrictEqual([]);
});

test('it starts one bridge and one terminal when a second revive lands while the bridge starts', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  const bridge = Promise.withResolvers<SpawnPlan | null>();

  ctx.startMessageBridge.mockImplementationOnce(() => bridge.promise);

  const first = ctx.adopter.adoptTerminal(session.id, 80, 24);

  await waitFor(() => {
    expect(ctx.startMessageBridge).toHaveBeenCalledOnce();
  });

  const second = await ctx.adopter.adoptTerminal(session.id, 80, 24);

  bridge.resolve({ bin: 'stub-harness', args: ['--remote', 'unix://codex.sock'] });

  const adopted = await first;

  expect(adopted).toBe(session);
  expect(second).toBeNull();
  expect(ctx.startMessageBridge).toHaveBeenCalledOnce();
  expect(ctx.stopMessageBridge).not.toHaveBeenCalled();
  expect(provider.harnesses).toHaveLength(1);
});

test('it stops the message bridge when the revived terminal fails to start', async () => {
  const provider = buildStubMemoryProvider({
    kind: 'local-pty',
    onSpawn: () => {
      throw new Error('harness refused');
    },
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  ctx.startMessageBridge.mockImplementationOnce(() =>
    Promise.resolve({ bin: 'stub-harness', args: ['--remote', 'unix://codex.sock'] }),
  );

  const adopted = ctx.adopter.adoptTerminal(session.id, 80, 24);

  await expect(adopted).rejects.toThrowWithMessage(Error, 'harness refused');

  expect(ctx.stopMessageBridge).toHaveBeenCalledExactlyOnceWith(toSessionID('s-c-1'));
});

test('it revives a session with the plugin folders its spawn kept', async () => {
  const adapter = buildStubHarnessAdapter();
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([adapter]);

  mkdirSync(join(ctx.directory, 'band'));

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
    pluginDirs: [join(ctx.directory, 'band')],
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  await ctx.adopter.adoptTerminal(session.id, 80, 24);

  expect(adapter.spawns).toStrictEqual([
    {
      opts: {
        prompt: '',
        resume: toAgentSessionID('c-1'),
        pluginDirs: [join(ctx.directory, 'band')],
      },
      session: toSessionID('s-c-1'),
    },
  ]);
});

test("it refuses to revive a session whose agent's configured plugin folder is gone, starting nothing", async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([
    {
      ...buildStubHarnessAdapter(),
      profile: {
        label: 'Claude',
        kind: 'claude',
        bin: 'stub-harness',
        models: null,
        spawnOptions: {
          model: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
          effort: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
        },
        pluginDirs: ['/nonexistent/plugins/shared'],
      },
    },
  ]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  const adopted = ctx.adopter.adoptTerminal(session.id, 80, 24);

  await expect(adopted).rejects.toMatchObject({
    code: 'bad_args',
    message: "plugin folder '/nonexistent/plugins/shared' does not exist",
  });

  expect(provider.harnesses).toStrictEqual([]);
});

test("it refuses to revive a session on a remote target once its agent's config sets plugin folders, starting nothing", async () => {
  const provider = buildStubMemoryProvider({ kind: 'remote-vm', remote: true });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'box', identity: 'remote-vm:test', provider })],
  });

  ctx.registry.replaceAdapters([
    {
      ...buildStubHarnessAdapter(),
      profile: {
        label: 'Claude',
        kind: 'claude',
        bin: 'stub-harness',
        models: null,
        spawnOptions: {
          model: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
          effort: {
            supported: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: null,
            note: null,
          },
        },
        pluginDirs: ['/opt/plugins/shared'],
      },
    },
  ]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: '/work',
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'box',
    targetIdentity: 'remote-vm:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.unrestored.add(session.id);

  const adopted = ctx.adopter.adoptTerminal(session.id, 80, 24);

  await expect(adopted).rejects.toMatchObject({
    code: 'unsupported',
    message:
      "target 'box' runs the agent on another machine, so it takes no pluginDirs; the agent's config or the spawn sets them",
  });

  expect(provider.harnesses).toStrictEqual([]);
});

test('it pins the adapter that revives the session once its terminal starts', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const started = buildStubHarnessAdapter();
  const current = buildStubHarnessAdapter();

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.pinAdapter(session, started);
  ctx.registry.replaceAdapters([current]);

  await ctx.adopter.adoptTerminal(session.id, 80, 24);

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  expect(ctx.registry.findSessionAdapter(session)).toBe(current);
});

test('it keeps the adapter pin of a session whose revive the caller withdraws', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const started = buildStubHarnessAdapter();

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  ctx.registry.sessions.push(session);
  ctx.registry.pinAdapter(session, started);
  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  await ctx.adopter.adoptTerminal(session.id, 80, 24, { canProceed: () => false });

  expect(ctx.registry.findSessionAdapter(session)).toBe(started);
});

test('it leaves no pin for a session that leaves the registry while its revive is checked', async () => {
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-c-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('c-1'),
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
  });

  const later = buildStubHarnessAdapter();

  ctx.registry.sessions.push(session);

  await ctx.adopter.adoptTerminal(session.id, 80, 24, {
    canProceed: () => {
      ctx.registry.sessions.splice(ctx.registry.sessions.indexOf(session), 1);

      return true;
    },
  });

  ctx.registry.replaceAdapters([later]);

  expect(ctx.registry.findSessionAdapter(session)).toBe(later);
});

test('it keeps the adapter pin of a session whose brokered harness refuses to start', async () => {
  const broker = buildStubBinderBroker('atc-');

  const provider = buildStubMemoryProvider({
    kind: 'cloud',
    remote: true,
    credentials: { kind: 'broker', broker, rebindChangedAuth: false },
    guest: { directory: '/guest/atc', atc: null },
    harnessStartRefusal: new Error('broker refused start'),
  });

  const started = { ...buildStubBrokeredGatewayAdapter(), takesMessages: true };

  const ctx = await setupTest({
    targets: [
      buildMockExecutionTarget({ id: 'far', kind: 'cloud', identity: 'cloud:test', provider }),
    ],
  });

  const session = buildMockSession({
    id: toSessionID('s-g-1'),
    cwd: ctx.directory,
    mode: 'headless',
    state: 'working',
    agentSessionID: toAgentSessionID('g-1'),
    agent: 'glm',
    target: 'far',
    targetIdentity: 'cloud:test',
  });

  const selection = started.findAuthSelection?.();

  invariant(selection);

  const planned = buildAuthBinding(selection.gateway, selection.profiles, [], null);

  invariant(!('problem' in planned));

  broker.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  broker.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.authBinder.createBinding(broker, {
    hostKey: session.id,
    target: 'far',
    targetIdentity: 'cloud:test',
    binding: planned.binding,
  });

  await ctx.authBinder.updateReady(session.id, attemptID);

  ctx.registry.sessions.push(session);
  ctx.registry.pinAdapter(session, started);
  ctx.registry.replaceAdapters([{ ...buildStubBrokeredGatewayAdapter(), takesMessages: false }]);

  const adopted = ctx.adopter.adoptTerminal(session.id, 80, 24);

  await expect(adopted).rejects.toThrowWithMessage(Error, 'broker refused start');

  expect(ctx.registry.findSessionAdapter(session)?.takesMessages).toBe(true);
});

test('it starts nothing for a crashed session the owner stops while its revive readies the host', async () => {
  const ready = Promise.withResolvers<void>();
  const provider = buildStubMemoryProvider({ prepareHost: () => ready.promise });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-crashed'),
    cwd: ctx.directory,
    agentSessionID: toAgentSessionID('c-crashed'),
  });

  ctx.registry.sessions.push(session);

  const adopting = ctx.adopter.adoptTerminal(session.id, 80, 24);

  await waitFor(() => {
    expect(provider.prepared).toHaveLength(1);
  });

  const outcome = await ctx.kill(session.id);

  ready.resolve();

  const adopted = await adopting;

  expect(outcome).toBe('stopped');
  expect(adopted).toBeNull();
  expect(provider.harnesses).toStrictEqual([]);
  expect(session).toMatchObject({ state: 'exited', desired: 'stop', lastMsg: 'killed' });
});

test('it starts nothing for a session the owner stops while an earlier kill of it settles', async () => {
  const provider = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-settling'),
    cwd: ctx.directory,
    agentSessionID: toAgentSessionID('c-settling'),
  });

  ctx.registry.sessions.push(session);

  // The adopt waits on that check before it does anything else, and the stop lands in the wait.
  const adopting = ctx.adopter.adoptTerminal(session.id, 80, 24);

  const outcome = await ctx.kill(session.id);
  const adopted = await adopting;

  expect(outcome).toBe('stopped');
  expect(adopted).toBeNull();
  expect(session.desired).toBe('stop');
});

test('it puts the host back to sleep when the owner stops a sleeping session while it wakes', async () => {
  const ready = Promise.withResolvers<void>();

  const provider = buildStubMemoryProvider({
    remote: true,
    capabilities: { suspend: true },
    guest: { directory: '/guest/atc', atc: null },
    prepareHost: () => ready.promise,
  });

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'box', identity: 'memory:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const session = buildMockSession({
    id: toSessionID('s-asleep'),
    agentSessionID: toAgentSessionID('c-asleep'),
    target: 'box',
    targetIdentity: 'memory:test',
    desired: 'sleep',
    suspended: true,
    vm: 'asleep',
  });

  ctx.registry.sessions.push(session);

  const adopting = ctx.adopter.adoptTerminal(session.id, 80, 24);

  await waitFor(() => {
    expect(provider.prepared).toHaveLength(1);
  });

  const outcome = await ctx.kill(session.id);

  ready.resolve();

  await adopting;

  expect(outcome).toBe('stopped');
  expect(provider.harnesses).toStrictEqual([]);
  expect(provider.suspended).toStrictEqual(['s-asleep']);
});

test('it counts a sleeping sub-session that a restore wakes with its host as started by the restore', async () => {
  const provider = buildStubMemoryProvider();

  const ctx = await setupTest({
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  ctx.registry.replaceAdapters([buildStubHarnessAdapter()]);

  const owner = buildMockSession({
    id: toSessionID('s-owner'),
    cwd: ctx.directory,
    agentSessionID: toAgentSessionID('c-owner'),
  });

  const asleep = buildMockSession({
    id: toSessionID('s-asleep'),
    cwd: ctx.directory,
    agentSessionID: toAgentSessionID('c-asleep'),
    hostKey: owner.id,
    suspended: true,
  });

  ctx.registry.sessions.push(owner, asleep);

  await ctx.adopter.adoptTerminal(owner.id, 80, 24, { isRestore: true });

  expect(asleep.pty).not.toBeNull();
  expect(asleep.restoredAtMs).toBeNumber();
});
