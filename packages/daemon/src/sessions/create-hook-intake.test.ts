import { Database } from 'bun:sqlite';
import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getString } from '@atc/core/test-utils/get-string';
import type { AdapterEvent } from '@atc/protocol';
import { PROTOCOL_V } from '@atc/protocol/wire';
import type { EventMsg } from '@atc/protocol/wire';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { buildMockMessageRecord } from '@atc/store/test-utils/build-mock-message-record';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createEventSignal } from '../transport/create-event-signal';
import { createEventTrail } from '../transport/create-event-trail';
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
  readonly takesSessionID?: boolean;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-hook-intake-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const adapter = buildStubHarnessAdapter({
    hooks: config.hooks,
    takesMessages: true,
    reportsTurns: true,
    ...(config.takesSessionID === undefined ? {} : { takesSessionID: config.takesSessionID }),
  });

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
  const applyTerminalEvent = mock<(sessionID: SessionID, ev: Readonly<AdapterEvent>) => void>();

  const hooks = createHookIntake({
    applyTerminalEvent,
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
    turns: { addTurn: () => Promise.reject(new Error('a terminal spawn queues no turn')) },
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
        mode: 'pty',
        outputSchema: null,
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

  const trail = createEventTrail({ manager, store, clock, eventSignal });

  return {
    directory: temporaryDirectory.path,
    store,
    spawnSession,
    readHelloAgent,
    adapter,
    manager,
    clock,
    runtimes,
    lines: recorder.lines,
    emitted,
    taps,
    messages,
    trail,
    updateBridgeThread,
    onAgentStarted,
    onNoteIgnored,
    onLastUsedUnchanged,
    applyTerminalEvent,
    hooks,
    openNoticeTap: (sessionID: SessionID) => {
      const notices: EventMsg[] = [];
      const inbox: EventMsg[] = [];

      const client: TapClient = {
        sendEvent: (event) => {
          if (event.ev === 'InboxNotice') {
            notices.push(event);
            void messages.ackNotice(client, sessionID, toMessageID(getString(event, 'message')));
          }

          if (event.ev === 'InboxMessage') {
            inbox.push(event);
          }
        },
      };

      messages.attachTap(client, sessionID, null, true);

      return { client, notices, inbox };
    },
    seed: {
      session: (name: string) =>
        manager.spawn({ cwd: temporaryDirectory.path, name, prompt: '', cols: 80, rows: 24 }),
    },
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

test('it keeps the log session a restored session held when a later hook reports another', async () => {
  const ctx = await setupTest({
    hooks: { UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-later') }] },
  });

  const sessionID = toSessionID('restored-codex');

  const session = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID,
      cwd: ctx.directory,
      agent: 'claude',
      agentSessionID: toAgentSessionID('a-first'),
      logAgentSessionID: toAgentSessionID('a-first'),
    }),
  );

  await ctx.hooks.applyHookEvent({ atcId: sessionID, event: 'UserPromptSubmit', payload: {} });

  expect([session.agentSessionID, session.logAgentSessionID]).toStrictEqual([
    toAgentSessionID('a-later'),
    toAgentSessionID('a-first'),
  ]);
});

test('it takes no log session from a report to a restored session whose first report atc refused', async () => {
  const ctx = await setupTest({
    hooks: { UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-later') }] },
  });

  const sessionID = toSessionID('restored-codex');

  const session = ctx.manager.restore(
    buildMockFleetEntry({
      sessionID,
      cwd: ctx.directory,
      agent: 'claude',
      agentSessionID: toAgentSessionID('a-first'),
      logReportTaken: true,
    }),
  );

  await ctx.hooks.applyHookEvent({ atcId: sessionID, event: 'UserPromptSubmit', payload: {} });

  // The store answers in order, so this read ends after any check a report started.
  await ctx.store.readAgentSessionHolders(toAgentSessionID('a-later'));

  expect([session.agentSessionID, session.logAgentSessionID]).toStrictEqual([
    toAgentSessionID('a-later'),
    undefined,
  ]);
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

test('it takes the first agent session a hook reports as the one whose logs atc reads', async () => {
  const ctx = await setupTest({
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-first') }] },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(session.logAgentSessionID).toBe(toAgentSessionID('a-first'));
  });
});

test('it keeps the first agent session when a later hook reports another', async () => {
  const ctx = await setupTest({
    hooks: {
      SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-first') }],
      UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-later') }],
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });
  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await waitFor(() => {
    expect([session.agentSessionID, session.logAgentSessionID]).toStrictEqual([
      toAgentSessionID('a-later'),
      toAgentSessionID('a-first'),
    ]);
  });
});

test('it fixes the log session on the first report even when it repeats the id the session holds', async () => {
  const ctx = await setupTest({
    hooks: {
      SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-first') }],
      UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-later') }],
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-first');

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });
  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await waitFor(() => {
    expect(session.logAgentSessionID).toBe(toAgentSessionID('a-first'));
  });
});

test('it never sets the log session of an agent whose session id atc chose', async () => {
  const ctx = await setupTest({
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-reported') }] },
    takesSessionID: true,
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const launched = session.logAgentSessionID;

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'SessionStart', payload: {} });

  expect([session.agentSessionID, session.logAgentSessionID]).toStrictEqual([
    toAgentSessionID('a-reported'),
    launched,
  ]);

  expect(launched).toBeDefined();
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

test('it records the time a session reports its start so its tap grace window opens', async () => {
  const ctx = await setupTest({
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('agent-1') }] },
  });

  const session = await ctx.seed.session('one');

  await ctx.hooks.applyHookEvent({
    atcId: session.id,
    event: 'SessionStart',
    payload: { session_id: 'agent-1' },
  });

  expect(ctx.runtimes.get(session.id)?.startedAt).toBe(ctx.clock.now());
});

test('it moves a message to answered from a Report line on the reporter socket', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'done' },
  });

  expect(ctx.emitted).toContainEqual({
    version: PROTOCOL_V,
    ev: 'SessionMessage',
    sessionID: session.id,
    message: sent.message,
    status: 'answered',
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
    textPreview: 'hello',
    sentAt: expect.any(Number),
    answeredAt: expect.any(Number),
    answerPreview: 'done',
  });
});

test('it ignores an answer from another session', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');
  const other = await ctx.seed.session('two');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: other.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'bogus' },
  });

  const stored = await ctx.store.readMessageByID(toMessageID(sent.message));

  expect(ctx.onNoteIgnored).toHaveBeenCalledExactlyOnceWith(other.id, 'answered');

  expect(
    ctx.emitted.filter((event) => event.ev === 'SessionMessage' && event['status'] === 'answered'),
  ).toStrictEqual([]);

  expect(stored?.status).toBe('queued');
});

test('it broadcasts a note from the reporter socket as SessionNote', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'note', label: 'blocked', text: 'need review' },
  });

  expect(ctx.emitted).toContainEqual({
    version: PROTOCOL_V,
    ev: 'SessionNote',
    sessionID: session.id,
    kind: 'blocked',
    text: 'need review',
    sentAt: expect.any(Number),
  });
});

test('it broadcasts no note from an unknown session', async () => {
  const ctx = await setupTest({ hooks: {} });

  await ctx.seed.session('one');

  await ctx.hooks.applyNote({
    atcId: toSessionID('nope'),
    event: 'Note',
    payload: { kind: 'note', label: 'blocked', text: 'bogus' },
  });

  expect(ctx.onNoteIgnored).toHaveBeenCalledExactlyOnceWith('nope', 'note');
  expect(ctx.emitted.filter((event) => event.ev === 'SessionNote')).toStrictEqual([]);
});

test('it leaves a note from an unknown session out of the trail', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  await ctx.hooks.applyNote({
    atcId: toSessionID('nope'),
    event: 'Note',
    payload: { kind: 'note', label: 'blocked', text: 'bogus' },
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'note', label: 'blocked', text: 'valid' },
  });

  const page = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: null,
    access: null,
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: session.id,
        name: 'one',
        kind: 'note',
        detail: 'valid',
        label: 'blocked',
      },
    ],
    more: false,
  });
});

test('it records a note in the trail with its label', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'note', label: 'blocked', text: 'need review' },
  });

  const page = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: null,
    access: null,
  });

  expect(page.events).toStrictEqual([
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: session.id,
      name: 'one',
      kind: 'note',
      detail: 'need review',
      label: 'blocked',
    },
  ]);
});

test('it returns the full text and answer through the message view while the event carries previews', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const text = 't'.repeat(3000);
  const answer = 'a'.repeat(3000);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text,
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer },
  });

  const view = await ctx.messages.readMessage(toMessageID(sent.message), 0);

  const broadcast = ctx.emitted.filter((event) => event.ev === 'SessionMessage');

  expect(view?.record).toMatchObject({ text, answer });
  expect(broadcast).toSatisfyAll((event) => !('text' in event) && !('answer' in event));

  expect(broadcast.map((event) => event['textPreview'])).toSatisfyAll(
    (preview) => preview === `${'t'.repeat(599)}…`,
  );
});

test('it caps a stored answer at the byte limit without splitting a character', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  // Each 'é' is two bytes, and the cut that leaves room for the ellipsis falls inside one.
  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'é'.repeat(40_000) },
  });

  const stored = await ctx.store.readMessageByID(toMessageID(sent.message));

  expect(stored?.answer).toBe(`${'é'.repeat(32_766)}…`);
  expect(new TextEncoder().encode(stored?.answer)).toHaveLength(65_535);
});

test('it gives two messages one turn answered the same turn and lists each beside the other', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const first = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'one',
    keyed: null,
    access: null,
    senderSession: null,
  });

  const second = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'two',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof first === 'object' && typeof second === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: {
      kind: 'answered',
      messages: [first.message, second.message],
      answer: 'both',
      turn: 't-1',
    },
  });

  const firstView = await ctx.messages.readMessage(toMessageID(first.message), 0);
  const secondView = await ctx.messages.readMessage(toMessageID(second.message), 0);

  expect(firstView).toMatchObject({
    record: { answer: 'both', turn: 't-1' },
    answeredWith: [{ id: second.message }],
  });

  expect(secondView).toMatchObject({
    record: { answer: 'both', turn: 't-1' },
    answeredWith: [{ id: first.message }],
  });
});

test("it wakes a held read of one turn's message with the whole group already answered", async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent: string[] = [];

  for (const text of ['one', 'two', 'three']) {
    const answer = await ctx.messages.writeSessionMessage({
      sessionID: session.id,
      caller: { kind: 'owner' },
      text,
      keyed: null,
      access: null,
      senderSession: null,
    });

    invariant(typeof answer === 'object');

    sent.push(answer.message);
  }

  const pending = ctx.messages.readMessage(toMessageID(sent[0] ?? ''), 10_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', messages: sent, answer: 'all', turn: 't-1' },
  });

  const woken = await pending;

  expect(woken).toMatchObject({
    record: { status: 'answered', turn: 't-1' },
    answeredWith: [{ id: sent[1] }, { id: sent[2] }],
  });
});

test('it lists no other messages for a message its own turn answered', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const first = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'one',
    keyed: null,
    access: null,
    senderSession: null,
  });

  const second = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'two',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof first === 'object' && typeof second === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: first.message, answer: 'first', turn: 't-1' },
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: second.message, answer: 'second', turn: 't-2' },
  });

  const firstView = await ctx.messages.readMessage(toMessageID(first.message), 0);
  const secondView = await ctx.messages.readMessage(toMessageID(second.message), 0);

  expect(firstView).toMatchObject({ record: { answer: 'first', turn: 't-1' }, answeredWith: [] });
  expect(secondView).toMatchObject({ record: { answer: 'second', turn: 't-2' }, answeredWith: [] });
});

test('it stores no turn for an answer reported without one', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const first = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'one',
    keyed: null,
    access: null,
    senderSession: null,
  });

  const second = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'two',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof first === 'object' && typeof second === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: first.message, answer: 'both' },
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: second.message, answer: 'both' },
  });

  const firstView = await ctx.messages.readMessage(toMessageID(first.message), 0);
  const secondView = await ctx.messages.readMessage(toMessageID(second.message), 0);

  expect(firstView).toMatchObject({ record: { answer: 'both' }, answeredWith: [] });
  expect(firstView?.record.turn).toBeUndefined();
  expect(secondView).toMatchObject({ record: { answer: 'both' }, answeredWith: [] });
  expect(secondView?.record.turn).toBeUndefined();
});

test("it answers one message of a running turn with the answer tool's text before the turn ends", async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };
  const sent: string[] = [];

  for (const text of ['one', 'two']) {
    const answer = await ctx.messages.writeSessionMessage({
      sessionID: session.id,
      caller: { kind: 'owner' },
      text,
      keyed: null,
      access: null,
      senderSession: null,
    });

    invariant(typeof answer === 'object');

    sent.push(answer.message);
  }

  ctx.messages.attachTap(tap, session.id, null, false);

  for (const message of sent) {
    await ctx.messages.ackMessage(tap, session.id, toMessageID(message), null);
  }

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent[0], answer: 'the lighthouse is lit' },
  });

  const firstView = await ctx.messages.readMessage(toMessageID(sent[0] ?? ''), 0);
  const secondView = await ctx.messages.readMessage(toMessageID(sent[1] ?? ''), 0);

  expect(firstView).toMatchObject({
    record: { status: 'answered', answer: 'the lighthouse is lit' },
    answeredWith: [],
  });

  expect(firstView?.record.turn).toBeUndefined();
  expect(secondView?.record.status).toBe('delivered');
});

test('it gives the final reply only to the message of a turn that the answer tool left unanswered', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };
  const sent: string[] = [];

  for (const text of ['one', 'two']) {
    const answer = await ctx.messages.writeSessionMessage({
      sessionID: session.id,
      caller: { kind: 'owner' },
      text,
      keyed: null,
      access: null,
      senderSession: null,
    });

    invariant(typeof answer === 'object');

    sent.push(answer.message);
  }

  ctx.messages.attachTap(tap, session.id, null, false);

  for (const message of sent) {
    await ctx.messages.ackMessage(tap, session.id, toMessageID(message), null);
  }

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent[0], answer: 'the lighthouse is lit' },
  });

  // The turn's report holds both ids, as a report that crossed the answer would, so the store
  // alone keeps the first answer.
  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', messages: sent, answer: 'the tide is out', turn: 't-1' },
  });

  const firstView = await ctx.messages.readMessage(toMessageID(sent[0] ?? ''), 0);
  const secondView = await ctx.messages.readMessage(toMessageID(sent[1] ?? ''), 0);

  expect(secondView).toMatchObject({
    record: { status: 'answered', answer: 'the tide is out', turn: 't-1' },
    answeredWith: [],
  });

  expect(firstView).toMatchObject({
    record: { status: 'answered', answer: 'the lighthouse is lit' },
    answeredWith: [],
  });

  expect(firstView?.record.turn).toBeUndefined();
});

test('it answers a message read for an answered message at once whatever the wait', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'done' },
  });

  // The clock never moves, so only a read that waits on no timer answers.
  const view = await ctx.messages.readMessage(toMessageID(sent.message), 10_000);

  expect(view?.record).toMatchObject({ status: 'answered', answer: 'done' });
});

test('it moves a delivered message to unanswered from an unanswered Note line', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.ackMessage(tap, session.id, toMessageID(sent.message), null);

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: {
      kind: 'unanswered',
      messages: [sent.message],
      reason: 'interrupted',
      turn: 't-1',
    },
  });

  expect(ctx.emitted).toContainEqual({
    version: PROTOCOL_V,
    ev: 'SessionMessage',
    sessionID: session.id,
    message: sent.message,
    status: 'unanswered',
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
    textPreview: 'hello',
    sentAt: expect.any(Number),
    deliveredAt: expect.any(Number),
    unansweredAt: expect.any(Number),
    unansweredReason: 'interrupted',
  });
});

test('it reads an unanswered message back with its reason and turn', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'unanswered', messages: [sent.message], reason: 'error', turn: 't-9' },
  });

  const view = await ctx.messages.readMessage(toMessageID(sent.message), 0);

  expect(view).toMatchObject({
    session: session.id,
    record: {
      id: sent.message,
      text: 'hello',
      status: 'unanswered',
      unansweredAt: expect.any(Number),
      unansweredReason: 'error',
      turn: 't-9',
    },
    answeredWith: [],
  });
});

test('it records an unanswered message in the trail', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'unanswered', messages: [sent.message], reason: 'refusal' },
  });

  const page = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: null,
    access: null,
  });

  expect(page.events).toStrictEqual([
    expect.objectContaining({ kind: 'message-queued' }),
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: session.id,
      name: 'one',
      kind: 'message-unanswered',
      detail: 'hello',
      message: toMessageID(sent.message),
    },
  ]);
});

test('it ignores an unanswered note from another session', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');
  const other = await ctx.seed.session('two');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: other.id,
    event: 'Note',
    payload: { kind: 'unanswered', messages: [sent.message], reason: 'error' },
  });

  const stored = await ctx.store.readMessageByID(toMessageID(sent.message));

  expect(ctx.onNoteIgnored).toHaveBeenCalledExactlyOnceWith(other.id, 'unanswered');
  expect(stored?.status).toBe('queued');
});

test('it wakes a held message read when the message turns unanswered', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  const pending = ctx.messages.readMessage(toMessageID(sent.message), 10_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'unanswered', messages: [sent.message], reason: 'interrupted' },
  });

  const view = await pending;

  expect(view?.record).toMatchObject({ status: 'unanswered', unansweredReason: 'interrupted' });
});

test('it answers a message read for an unanswered message at once whatever the wait', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'unanswered', messages: [sent.message], reason: 'error' },
  });

  const view = await ctx.messages.readMessage(toMessageID(sent.message), 10_000);

  expect(view?.record.status).toBe('unanswered');
});

test('it keeps a message unanswered when an answer arrives later', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'unanswered', messages: [sent.message], reason: 'interrupted' },
  });

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'late' },
  });

  const stored = await ctx.store.readMessageByID(toMessageID(sent.message));

  expect(ctx.onNoteIgnored).toHaveBeenCalledExactlyOnceWith(session.id, 'answered');
  expect(stored?.status).toBe('unanswered');
});

test('it records each message status change in the trail in order', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.ackMessage(tap, session.id, toMessageID(sent.message), null);

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'done' },
  });

  const page = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: null,
    access: null,
  });

  expect(page.events).toStrictEqual([
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: session.id,
      name: 'one',
      kind: 'message-queued',
      detail: 'hello',
      message: toMessageID(sent.message),
    },
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: session.id,
      name: 'one',
      kind: 'message-delivered',
      detail: 'hello',
      message: toMessageID(sent.message),
    },
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: session.id,
      name: 'one',
      kind: 'message-answered',
      detail: 'done',
      message: toMessageID(sent.message),
    },
  ]);
});

test('it hands the sending session an answer notice with the answer once the recipient answers', async () => {
  const ctx = await setupTest({ hooks: {} });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const tap = ctx.openNoticeTap(sender.id);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'is the build green',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: recipient.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'the build is green' },
  });

  await waitFor(() => {
    expect(tap.notices).toStrictEqual([
      {
        version: PROTOCOL_V,
        ev: 'InboxNotice',
        sessionID: sender.id,
        message: sent.message,
        from: recipient.id,
        status: 'answered',
        answer: 'the build is green',
        at: expect.any(Number),
      },
    ]);
  });

  expect(tap.inbox).toStrictEqual([]);
});

test('it hands the sending session an unanswered notice with the reason when the turn is interrupted', async () => {
  const ctx = await setupTest({ hooks: {} });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const tap = ctx.openNoticeTap(sender.id);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'rename the module',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: recipient.id,
    event: 'Note',
    payload: {
      kind: 'unanswered',
      messages: [sent.message],
      reason: 'interrupted',
      turn: 't-1',
    },
  });

  await waitFor(() => {
    expect(tap.notices).toStrictEqual([
      {
        version: PROTOCOL_V,
        ev: 'InboxNotice',
        sessionID: sender.id,
        message: sent.message,
        from: recipient.id,
        status: 'unanswered',
        reason: 'interrupted',
        at: expect.any(Number),
      },
    ]);
  });
});

test('it hands one answer notice for a message whose answer is reported twice', async () => {
  const ctx = await setupTest({ hooks: {} });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const tap = ctx.openNoticeTap(sender.id);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'count the open issues',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  const answer = {
    atcId: recipient.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'seven' },
  };

  await ctx.hooks.applyNote(answer);
  await ctx.hooks.applyNote(answer);

  await waitFor(() => {
    expect(tap.notices).toHaveLength(1);
  });

  const replay = ctx.openNoticeTap(sender.id);

  const page = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: sender.id,
    access: null,
  });

  expect(replay.notices).toStrictEqual([]);

  expect(page.events.map((entry) => [entry.kind, entry.message])).toStrictEqual([
    ['notice-queued', sent.message],
    ['notice-delivered', sent.message],
  ]);
});

test('it hands no second answer notice when an answer is reported for a message already answered', async () => {
  const ctx = await setupTest({ hooks: {} });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'bump the version',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.store.updateMessagesAnswered(
    [toMessageID(sent.message)],
    { atcID: recipient.id },
    { answer: 'the version is bumped', at: ctx.clock.now() },
  );

  const tap = ctx.openNoticeTap(sender.id);

  await waitFor(() => {
    expect(tap.notices).toHaveLength(1);
  });

  await ctx.hooks.applyNote({
    atcId: recipient.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'the version is bumped' },
  });

  const replay = ctx.openNoticeTap(sender.id);

  expect(ctx.onNoteIgnored).toHaveBeenCalledWith(recipient.id, 'answered');
  expect(replay.notices).toStrictEqual([]);
  expect(tap.notices).toHaveLength(1);
});

test('it keeps the answer notice of an exited sender queued and hands it over once the sender taps again', async () => {
  const ctx = await setupTest({ hooks: {} });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'review the diff',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.manager.kill(sender.id);

  await ctx.hooks.applyNote({
    atcId: recipient.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'the diff looks fine' },
  });

  const queued = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: sender.id,
    access: null,
  });

  expect(queued.events).toPartiallyContain({
    kind: 'notice-queued',
    message: toMessageID(sent.message),
  });

  const tap = ctx.openNoticeTap(sender.id);

  await waitFor(() => {
    expect(tap.notices).toPartiallyContain({
      message: sent.message,
      status: 'answered',
      answer: 'the diff looks fine',
    });
  });
});

test('it hands no answer notice for a message sent with no sending session', async () => {
  const ctx = await setupTest({ hooks: {} });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const tap = ctx.openNoticeTap(sender.id);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'owner' },
    text: 'check the logs',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: recipient.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'the logs are clean' },
  });

  const page = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: sender.id,
    access: null,
  });

  expect(tap.notices).toStrictEqual([]);
  expect(page.events).not.toPartiallyContain({ kind: 'notice-queued' });
});

test('it hands no answer notice to a sender tap that did not ask for notices or to the notice taps of other sessions', async () => {
  const ctx = await setupTest({ hooks: {} });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, sender.id, null, false);

  const bystander = await ctx.seed.session('bystander');

  const unrelated = ctx.openNoticeTap(recipient.id);
  const watcher = ctx.openNoticeTap(bystander.id);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'tag the release',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.hooks.applyNote({
    atcId: recipient.id,
    event: 'Note',
    payload: { kind: 'answered', message: sent.message, answer: 'tagged' },
  });

  const page = await ctx.trail.readEvents({
    afterID: null,
    limit: 10,
    waitMs: 0,
    sessionID: sender.id,
    access: null,
  });

  expect(page.events).toPartiallyContain({
    kind: 'notice-queued',
    message: toMessageID(sent.message),
  });

  expect(tap.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ ev: 'InboxNotice' }));
  expect(unrelated.notices).toStrictEqual([]);
  expect(watcher.notices).toStrictEqual([]);
  expect(ctx.emitted.filter((event) => event.ev === 'InboxNotice')).toStrictEqual([]);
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

test("it records a turn's end in the trail with its turn.ended event", async () => {
  const ctx = await setupTest({ hooks: {} });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.addTurn(session.id, { number: 1, prompt: 'tidy the notes' });

  ctx.hooks.recordTurnEvent(
    session.id,
    { kind: 'done' },
    {
      kind: 'ended',
      number: 1,
      end: { kind: 'done' },
    },
  );

  await waitFor(async () => {
    const rows = await ctx.store.readLatestEvents(10, null);

    expect(rows).toMatchObject([
      { atcID: session.id, kind: 'done' },
      { atcID: session.id, kind: 'turn.ended', turn: 1, end: { kind: 'done' } },
    ]);
  });
});

test("it passes a terminal agent's hook events to its turns when the agent reports turns", async () => {
  const ctx = await setupTest({ hooks: { UserPromptSubmit: [{ kind: 'working' }] } });
  const spawned = await ctx.spawnSession(ctx.directory, 'claude');

  const sessionID = toSessionID(spawned.session.id);

  await ctx.hooks.applyHookEvent({ atcId: sessionID, event: 'UserPromptSubmit', payload: {} });

  expect(ctx.applyTerminalEvent.mock.calls).toStrictEqual([[sessionID, { kind: 'working' }]]);
});

test('it keeps the hook events of an agent that reports no turns from the turns', async () => {
  const ctx = await setupTest({ hooks: { UserPromptSubmit: [{ kind: 'working' }] } });
  const spawned = await ctx.spawnSession(ctx.directory, 'grok');

  await ctx.hooks.applyHookEvent({
    atcId: toSessionID(spawned.session.id),
    event: 'UserPromptSubmit',
    payload: {},
  });

  expect(ctx.applyTerminalEvent).not.toHaveBeenCalled();
});

test('it keeps handling hook events after the store refuses to record one', async () => {
  const ctx = await setupTest({
    hooks: { Stop: [{ kind: 'working' }], Notification: [{ kind: 'done' }] },
  });

  const session = await ctx.seed.session('worker');

  const db = new Database(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'Stop', payload: {} });

  await waitFor(() => {
    expect(ctx.lines).toSatisfyAny((line: string) =>
      line.startsWith(
        `atc hook event=unrecorded hook=Stop session=${session.id} error=SQLiteError`,
      ),
    );
  });

  db.run('DROP TRIGGER refuse');

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'Notification', payload: {} });

  await waitFor(async () => {
    const rows = await ctx.store.readLatestEvents(10, null);

    expect(rows).toMatchObject([{ atcID: session.id, kind: 'done' }]);
  });
});

test('it logs a refused move of a session messages and trail to a new agent session', async () => {
  const ctx = await setupTest({
    hooks: { UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-1') }] },
  });

  const session = await ctx.seed.session('worker');

  await ctx.store.writeMessage(
    buildMockMessageRecord({ id: toMessageID('m-1'), atcID: session.id }),
  );

  await ctx.store.recordTrailEntry({
    at: 1000,
    atcID: session.id,
    agentSessionID: null,
    kind: 'message-queued',
    message: toMessageID('m-1'),
    detail: 'hello',
  });

  const db = new Database(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse_messages BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  db.run(
    "CREATE TRIGGER refuse_events BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  await ctx.hooks.applyHookEvent({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await waitFor(() => {
    expect(ctx.lines).toSatisfyAny((line: string) =>
      line.startsWith(`atc message-owner event=unrecorded session=${session.id} error=SQLiteError`),
    );

    expect(ctx.lines).toSatisfyAny((line: string) =>
      line.startsWith(`atc trail-owner event=unrecorded session=${session.id} error=SQLiteError`),
    );
  });
});

test('it logs a last-used agent the store refuses to record', async () => {
  const ctx = await setupTest({ hooks: { SessionStart: [{ kind: 'started' }] } });
  const spawned = await ctx.spawnSession(ctx.directory, 'grok');

  const db = new Database(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON prefs BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  await ctx.hooks.applyHookEvent({
    atcId: toSessionID(spawned.session.id),
    event: 'SessionStart',
    payload: {},
  });

  await waitFor(() => {
    expect(ctx.lines).toSatisfyAny((line: string) =>
      line.startsWith(
        `atc last-used-agent event=unrecorded session=${spawned.session.id} error=SQLiteError`,
      ),
    );
  });
});

test('it spawns a session whose folder the store refuses to record', async () => {
  const ctx = await setupTest({ hooks: {} });

  const db = new Database(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON spawn_history BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  const spawned = await ctx.spawnSession(ctx.directory, 'claude');

  await waitFor(() => {
    expect(ctx.lines).toSatisfyAny((line: string) =>
      line.startsWith(
        `atc spawn-dir event=unrecorded session=${spawned.session.id} error=SQLiteError`,
      ),
    );
  });
});

test('it logs a turn answer the store refuses to record and leaves the message delivered', async () => {
  const ctx = await setupTest({ hooks: {} });
  const session = await ctx.seed.session('worker');

  await ctx.store.writeMessage(
    buildMockMessageRecord({ id: toMessageID('m-1'), atcID: session.id, status: 'delivered' }),
  );

  const db = new Database(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'answered', messages: ['m-1'], answer: 'all green' },
  });

  const stored = await ctx.store.readMessageByID(toMessageID('m-1'));

  expect(ctx.lines).toSatisfyAny((line: string) =>
    line.startsWith(
      `atc note event=unrecorded kind=answered session=${session.id} error=SQLiteError`,
    ),
  );

  expect(stored).toMatchObject({ status: 'delivered' });
});
