import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { AdapterEvent } from '@atc/protocol';
import type { EventMsg } from '@atc/protocol/wire';
import { createStateStore } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { buildMockMessageRecord } from '@atc/store/test-utils/build-mock-message-record';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createEventSignal } from '../transport/create-event-signal';
import { createIdempotencyLedger } from '../transport/create-idempotency-ledger';
import { loadHelloAnswer } from '../transport/load-hello-answer';
import type { TapClient } from '../types';
import { createHookIntake } from './create-hook-intake';
import { createMessageService } from './create-message-service';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSpawnService } from './create-spawn-service';
import { createTapRegistry } from './create-tap-registry';

interface SetupTestConfig {
  readonly hooks: Readonly<Record<string, readonly Readonly<AdapterEvent>[]>>;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-hook-intake-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await createStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const adapter = buildStubHarnessAdapter({ hooks: config.hooks, takesMessages: true });
  const grokAdapter = buildStubHarnessAdapter({ id: 'grok', hooks: config.hooks });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [adapter, grokAdapter],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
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

  const emitted: EventMsg[] = [];
  const eventSignal = createEventSignal(clock);
  const taps = createTapRegistry<TapClient>();

  const emitEvent = (event: EventMsg) => {
    emitted.push(event);
  };

  const messages = createMessageService({
    manager,
    store,
    clock,
    ledger: createIdempotencyLedger(store, 'local', () => {}, clock),
    taps,
    findRuntime: (id) => runtimes.get(id),
    eventSignal,
    emitEvent,
    findHookScope: () => null,
    isProcessEnded: () => false,
    tapGraceMs: 15_000,
  });

  const updateBridgeThread = mock<(sessionID: SessionID, agentSessionID: string) => void>();
  const onAgentStarted = mock<(sessionID: SessionID) => Promise<void>>(() => Promise.resolve());
  const onNoteIgnored = mock<(sessionID: string, kind: string) => void>();
  const onLastUsedUnchanged = mock<(sessionID: SessionID) => void>();

  const hooks = createHookIntake({
    manager,
    store,
    clock,
    messages,
    taps,
    findRuntime: (id) => runtimes.get(id),
    eventSignal,
    emitEvent,
    findHookScope: () => null,
    updateBridgeThread,
    onAgentStarted,
    onNoteIgnored,
    onLastUsedUnchanged,
  });

  const spawns = createSpawnService({
    manager,
    store,
    clock,
    ledger: createIdempotencyLedger(store, 'local', () => {}, clock),
    findRuntime: (id) => runtimes.get(id),
    gitTransports: ['https', 'ssh'],
    gitCredentials: new Map(),
    defaults: { defaultTarget: 'local' },
  });

  const spawnSession = (cwd: string, agent: 'claude' | 'grok') =>
    spawns.spawnSession(
      () => ({
        cwd,
        name: 'worker',
        prompt: '',
        cols: 80,
        rows: 24,
        resume: false,
        namedBy: 'user',
        agent,
        parent: null,
        spawner: null,
        atcAccess: null,
        overrides: {},
        target: 'local',
        workspace: null,
        scope: null,
        autoDir: false,
      }),
      null,
      null,
    );

  const readHelloAgent = async () => {
    const answer = await loadHelloAnswer(
      buildStubDaemonContext({ loadLastUsedAgent: () => store.loadLastUsedAgent() }),
      null,
    );

    return answer.lastUsedAgent;
  };

  return {
    directory: temporaryDirectory.path,
    store,
    spawnSession,
    readHelloAgent,
    adapter,
    manager,
    runtimes,
    lines: recorder.lines,
    emitted,
    messages,
    updateBridgeThread,
    onAgentStarted,
    onNoteIgnored,
    onLastUsedUnchanged,
    hooks,
  };
}

test('it records a hook line in the trail under the event its adapter planned', async () => {
  const ctx = await setupTest({ hooks: { Stop: [{ kind: 'done' }] } });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'Stop', payload: {} });

  await waitFor(async () => {
    const rows = await ctx.store.readLatestEvents(10, null);

    expect(rows).toMatchObject([{ atcID: session.id, kind: 'done' }]);
  });
});

test('it passes back the harness state the same session last returned', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'PreToolUse', payload: {} });
  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'PreToolUse', payload: {} });

  expect(ctx.adapter.hookReads.map((read) => read.previous)).toStrictEqual([undefined, 1]);
});

test('it drops a hook line from a harness nested inside the session', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({
    atcId: session.id,
    event: 'PreToolUse',
    payload: {},
    agent: 'claude',
  });

  await ctx.hooks.applyHookEvent({
    atcId: session.id,
    event: 'PreToolUse',
    payload: {},
    agent: 'grok',
  });

  expect(ctx.adapter.hookReads).toHaveLength(1);
  expect(ctx.lines).toSatisfyAny((line: string) => line.startsWith('atc hook event=dropped'));
});

test('it reports claude as the last-used agent after a spawned claude session reports its start', async () => {
  const ctx = await setupTest({ hooks: { SessionStart: [{ kind: 'started' }] } });

  await ctx.store.writeLastUsedAgent('grok');

  const spawned = await ctx.spawnSession(ctx.directory, 'claude');

  await ctx.hooks.applyHookEvent({
    atcId: toSessionID(spawned.session.id),
    event: 'SessionStart',
    payload: {},
  });

  await waitFor(async () => {
    const agent = await ctx.readHelloAgent();

    expect(agent).toBe('claude');
  });
});

test('it reports grok as the last-used agent after a spawned grok session reports its start', async () => {
  const ctx = await setupTest({ hooks: { SessionStart: [{ kind: 'started' }] } });

  await ctx.store.writeLastUsedAgent('claude');

  const spawned = await ctx.spawnSession(ctx.directory, 'grok');

  await ctx.hooks.applyHookEvent({
    atcId: toSessionID(spawned.session.id),
    event: 'SessionStart',
    payload: {},
  });

  await waitFor(async () => {
    const agent = await ctx.readHelloAgent();

    expect(agent).toBe('grok');
  });
});

test('it keeps the last-used agent a hello reports when a restored grok session reports its start', async () => {
  const ctx = await setupTest({ hooks: { SessionStart: [{ kind: 'started' }] } });

  const sessionID = toSessionID('restored-grok');

  await ctx.store.writeLastUsedAgent('claude');

  ctx.manager.restore(buildMockFleetEntry({ sessionID, cwd: ctx.directory, agent: 'grok' }));

  await ctx.hooks.applyHookEvent({ atcId: sessionID, event: 'SessionStart', payload: {} });

  expect(ctx.onLastUsedUnchanged).toHaveBeenCalledExactlyOnceWith(sessionID);

  const agent = await ctx.readHelloAgent();

  expect(agent).toBe('claude');
});

test('it leaves the last-used agent when no spawn waits on the start a session reports', async () => {
  const ctx = await setupTest({ hooks: { SessionStart: [{ kind: 'started' }] } });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });

  expect(ctx.onLastUsedUnchanged).toHaveBeenCalledExactlyOnceWith(session.id);
});

test('it reports the start of a session agent so its tap is watched for', async () => {
  const ctx = await setupTest({ hooks: { SessionStart: [{ kind: 'started' }] } });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });

  expect(ctx.onAgentStarted).toHaveBeenCalledExactlyOnceWith(session.id);
});

test('it settles a start report only once the agent start lets it go on', async () => {
  const ctx = await setupTest({ hooks: { SessionStart: [{ kind: 'started' }] } });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const startHold = Promise.withResolvers<void>();
  const order: string[] = [];

  ctx.onAgentStarted.mockImplementation(() => startHold.promise);

  const applied = (async () => {
    await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });

    order.push('report settled');
  })();

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  order.push('start released');
  startHold.resolve();

  await applied;

  expect(order).toStrictEqual(['start released', 'report settled']);
});

test('it moves the bridge to the conversation a session start shows', async () => {
  const ctx = await setupTest({
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-2') }] },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });

  expect(ctx.updateBridgeThread).toHaveBeenCalledExactlyOnceWith(session.id, 'a-2');
});

test('it records a note from a listed session and broadcasts it', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'note', label: 'progress', text: 'halfway there' },
  });

  const rows = await ctx.store.readLatestEvents(10, null);

  expect(rows).toMatchObject([{ atcID: session.id, kind: 'note' }]);
  expect(ctx.emitted).toPartiallyContain({ ev: 'SessionNote', sessionID: session.id });
});

test('it ignores a note from a session the fleet does not list', async () => {
  const ctx = await setupTest({ hooks: {} });

  await ctx.hooks.applyNote({
    atcId: toSessionID('s-gone'),
    event: 'Note',
    payload: { kind: 'note', label: 'progress', text: 'halfway there' },
  });

  expect(ctx.onNoteIgnored).toHaveBeenCalledExactlyOnceWith('s-gone', 'note');
});

test('it answers the messages a turn answer names', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.writeMessage(
    buildMockMessageRecord({ id: toMessageID('m-1'), atcID: session.id, status: 'delivered' }),
  );

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', messages: ['m-1'], answer: 'all green' },
  });

  const stored = await ctx.store.readMessageByID(toMessageID('m-1'));

  expect(stored).toMatchObject({ status: 'answered', answer: 'all green' });
});

test('it ignores a turn answer that names no message the session holds', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', messages: ['m-gone'], answer: 'all green' },
  });

  expect(ctx.onNoteIgnored).toHaveBeenCalledExactlyOnceWith(session.id, 'answered');
});

test('it records a wait the screen shows in the trail as a needs-input event', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const written = await ctx.hooks.recordScreenNeedsInput(session.id, 'waiting at a prompt');
  const rows = await ctx.store.readLatestEvents(10, null);

  expect(written).toBeTrue();

  expect(rows).toMatchObject([
    { atcID: session.id, kind: 'blocked', detail: 'waiting at a prompt' },
  ]);
});

test('it logs a screen wait the trail refuses with the session id', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.stop();

  const written = await ctx.hooks.recordScreenNeedsInput(session.id, 'waiting at a prompt');

  expect(written).toBeFalse();

  expect(ctx.lines).toContainEqual(
    expect.toStartWith(`atc screen event=unrecorded session=${session.id} error=`),
  );
});

test('it records a headless turn in the trail under a synthetic event', async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.hooks.recordHeadlessTurnEvent(session.id, { kind: 'done' });

  await waitFor(async () => {
    const rows = await ctx.store.readLatestEvents(10, null);

    expect(rows).toMatchObject([{ atcID: session.id, kind: 'done' }]);
  });
});
