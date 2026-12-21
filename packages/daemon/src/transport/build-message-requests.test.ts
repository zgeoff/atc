import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildMockMessageRecord } from '@atc/store/test-utils/build-mock-message-record';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createHookIntake } from '../sessions/create-hook-intake';
import { createMessageService } from '../sessions/create-message-service';
import { createSessionManager } from '../sessions/create-session-manager';
import { createSessionRuntime } from '../sessions/create-session-runtime';
import type { SessionRuntime } from '../sessions/create-session-runtime';
import { createTapRegistry } from '../sessions/create-tap-registry';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import type { TapClient } from '../types';
import { buildMessageRequests } from './build-message-requests';
import { createEventSignal } from './create-event-signal';
import { createIdempotencyLedger } from './create-idempotency-ledger';
import type { ConnectionIdentity } from './request-deps';

interface SetupTestConfig {
  readonly takesMessages: boolean;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-message-requests-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(100_000);

  const runtimes = new Map<SessionID, SessionRuntime>();
  const hidden = new Set<SessionID>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [
      buildStubHarnessAdapter({
        takesMessages: config.takesMessages,
        hooks: {
          SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('agent-1') }],
        },
      }),
    ],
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

  const taps = createTapRegistry<TapClient>();
  const eventSignal = createEventSignal(clock);

  const messages = createMessageService({
    manager,
    store,
    clock,
    ledger: createIdempotencyLedger(store, 'local', () => {}, clock),
    taps,
    findRuntime: (id) => runtimes.get(id),
    eventSignal,
    emitEvent: () => {},
    findHookScope: () => null,
    isProcessEnded: () => false,
    tapGraceMs: 15_000,
  });

  const hooks = createHookIntake({
    applyTerminalEvent: () => {},
    manager,
    store,
    clock,
    messages,
    taps,
    findRuntime: (id) => runtimes.get(id),
    eventSignal,
    emitEvent: () => {},
    findHookScope: () => null,
    updateBridgeThread: () => {},
    onAgentStarted: () => Promise.resolve(),
  });

  const daemon = buildStubDaemonContext({
    isSessionVisible: (id) => !hidden.has(id),
    writeSessionMessage: (params) => messages.writeSessionMessage(params),
    attachTap: (client, sessionID, access, notices) =>
      messages.attachTap(client, sessionID, access, notices),
    ackMessage: (client, sessionID, messageID, access) =>
      messages.ackMessage(client, sessionID, messageID, access),
    ackNotice: (client, sessionID, messageID) => messages.ackNotice(client, sessionID, messageID),
    readMessage: (messageID, waitMs) => messages.readMessage(messageID, waitMs),
  });

  return {
    directory: temporaryDirectory.path,
    clock,
    store,
    manager,
    hidden,
    messages,
    daemon,
    buildRequests: (identity: Partial<ConnectionIdentity> = {}) =>
      buildMessageRequests({
        ctx: daemon,
        client: { sendOutput: () => {}, sendEvent: () => {} },
        identity: {
          principal: null,
          callerSession: null,
          peerSession: null,
          helloClient: 'atc/test',
          ...identity,
        },
      }),
    seed: {
      session: (name: string) =>
        manager.spawn({ cwd: temporaryDirectory.path, name, prompt: '', cols: 80, rows: 24 }),
      startedSession: async (name: string) => {
        const session = await manager.spawn({
          cwd: temporaryDirectory.path,
          name,
          prompt: '',
          cols: 80,
          rows: 24,
        });

        await hooks.applyHookEvent({
          atcId: session.id,
          event: 'SessionStart',
          payload: { session_id: 'agent-1' },
        });

        return session;
      },
    },
  };
}

test('it queues a message for a session that takes messages', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const answer = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  expect(answer).toStrictEqual({ message: expect.stringMatching(/^m-/u), status: 'queued' });
});

test('it answers a message for an unknown session with no_such_session', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const requests = ctx.buildRequests();

  expect(
    requests.applySessionMessage({ session: toSessionID('nope'), text: 'hello' }, ctx.daemon, null),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it answers a message for a killed session with session_dead', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  await ctx.manager.kill(session.id);

  expect(
    requests.applySessionMessage({ session: session.id, text: 'hello' }, ctx.daemon, null),
  ).rejects.toMatchObject({ code: 'session_dead' });
});

test('it refuses a message to a session whose agent cannot take messages as unsupported', async () => {
  const ctx = await setupTest({ takesMessages: false });
  const session = await ctx.seed.session('grok-one');

  const requests = ctx.buildRequests();

  expect(
    requests.applySessionMessage({ session: session.id, text: 'hello' }, ctx.daemon, null),
  ).rejects.toMatchObject({ code: 'unsupported' });
});

test('it refuses a message once the grace window passes with no tap ever attached as unsupported', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.startedSession('one');

  const requests = ctx.buildRequests();

  ctx.clock.advance(15_000);

  expect(
    requests.applySessionMessage({ session: session.id, text: 'late' }, ctx.daemon, null),
  ).rejects.toMatchObject({
    code: 'unsupported',
    message: `session '${session.id}' never attached a message tap`,
  });
});

test('it refuses a tap on a session whose agent cannot take messages', async () => {
  const ctx = await setupTest({ takesMessages: false });
  const session = await ctx.seed.session('grok-one');

  const requests = ctx.buildRequests();

  expect(() => requests.applyTap({ session: session.id, notices: false }, ctx.daemon)).toThrow(
    expect.objectContaining({ code: 'unsupported' }),
  );
});

test('it refuses a tap on an unknown session', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const requests = ctx.buildRequests();

  expect(() =>
    requests.applyTap({ session: toSessionID('nope'), notices: false }, ctx.daemon),
  ).toThrow(expect.objectContaining({ code: 'no_such_session' }));
});

test('it moves an acked message to delivered', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  requests.applyTap({ session: session.id, notices: false }, ctx.daemon);

  const acked = await requests.applyMessageAck(
    { session: session.id, message: toMessageID(sent.message) },
    ctx.daemon,
  );

  expect(acked).toStrictEqual({ message: toMessageID(sent.message), status: 'delivered' });
});

test('it refuses an ack from a connection that is not the session tap', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tapper = ctx.buildRequests();
  const other = ctx.buildRequests();

  const sent = await tapper.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  tapper.applyTap({ session: session.id, notices: false }, ctx.daemon);

  expect(
    other.applyMessageAck({ session: session.id, message: toMessageID(sent.message) }, ctx.daemon),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it answers a repeat ack with the current status', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  requests.applyTap({ session: session.id, notices: false }, ctx.daemon);

  await requests.applyMessageAck(
    { session: session.id, message: toMessageID(sent.message) },
    ctx.daemon,
  );

  const repeat = await requests.applyMessageAck(
    { session: session.id, message: toMessageID(sent.message) },
    ctx.daemon,
  );

  expect(repeat).toStrictEqual({ message: toMessageID(sent.message), status: 'delivered' });
});

test('it rejects an ack of an unknown message as bad_args', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  requests.applyTap({ session: session.id, notices: false }, ctx.daemon);

  expect(
    requests.applyMessageAck(
      { session: session.id, message: toMessageID('m-unknown') },
      ctx.daemon,
    ),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it reads a queued message back through message.get', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  const queued = await requests.applyMessageGet(
    { message: toMessageID(sent.message), waitMs: 0 },
    ctx.daemon,
  );

  expect(queued).toStrictEqual({
    message: toMessageID(sent.message),
    session: session.id,
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
    text: 'hello',
    status: 'queued',
    sentAt: expect.any(Number),
    turn: null,
    answeredWith: [],
  });
});

test('it reads a delivered message back through message.get', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  requests.applyTap({ session: session.id, notices: false }, ctx.daemon);

  await requests.applyMessageAck(
    { session: session.id, message: toMessageID(sent.message) },
    ctx.daemon,
  );

  const delivered = await requests.applyMessageGet(
    { message: toMessageID(sent.message), waitMs: 0 },
    ctx.daemon,
  );

  expect(delivered).toStrictEqual({
    message: toMessageID(sent.message),
    session: session.id,
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
    text: 'hello',
    status: 'delivered',
    sentAt: expect.any(Number),
    deliveredAt: expect.any(Number),
    turn: null,
    answeredWith: [],
  });
});

test('it reads an answered message back through message.get', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  requests.applyTap({ session: session.id, notices: false }, ctx.daemon);

  await requests.applyMessageAck(
    { session: session.id, message: toMessageID(sent.message) },
    ctx.daemon,
  );

  await ctx.store.updateMessagesAnswered(
    [toMessageID(sent.message)],
    { atcID: session.id },
    { answer: 'done', at: ctx.clock.now() },
  );

  const answered = await requests.applyMessageGet(
    { message: toMessageID(sent.message), waitMs: 0 },
    ctx.daemon,
  );

  expect(answered).toStrictEqual({
    message: toMessageID(sent.message),
    session: session.id,
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
    text: 'hello',
    status: 'answered',
    answer: 'done',
    sentAt: expect.any(Number),
    deliveredAt: expect.any(Number),
    answeredAt: expect.any(Number),
    turn: null,
    answeredWith: [],
  });
});

test('it rejects message.get for an unknown message as bad_args', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const requests = ctx.buildRequests();

  expect(
    requests.applyMessageGet({ message: toMessageID('m-unknown'), waitMs: 0 }, ctx.daemon),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it reads two messages one turn answered together back each listing the other', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const first = await requests.applySessionMessage(
    { session: session.id, text: 'one' },
    ctx.daemon,
    null,
  );

  const second = await requests.applySessionMessage(
    { session: session.id, text: 'two' },
    ctx.daemon,
    null,
  );

  await ctx.store.updateMessagesAnswered(
    [toMessageID(first.message), toMessageID(second.message)],
    { atcID: session.id },
    { answer: 'both', at: ctx.clock.now(), turn: 't-1' },
  );

  const firstRead = await requests.applyMessageGet(
    { message: toMessageID(first.message), waitMs: 0 },
    ctx.daemon,
  );

  const secondRead = await requests.applyMessageGet(
    { message: toMessageID(second.message), waitMs: 0 },
    ctx.daemon,
  );

  expect([firstRead, secondRead]).toStrictEqual([
    {
      message: first.message,
      session: session.id,
      from: 'owner',
      sender: { kind: 'owner', name: 'owner' },
      text: 'one',
      status: 'answered',
      answer: 'both',
      sentAt: expect.any(Number),
      answeredAt: expect.any(Number),
      turn: 't-1',
      answeredWith: [second.message],
    },
    {
      message: second.message,
      session: session.id,
      from: 'owner',
      sender: { kind: 'owner', name: 'owner' },
      text: 'two',
      status: 'answered',
      answer: 'both',
      sentAt: expect.any(Number),
      answeredAt: expect.any(Number),
      turn: 't-1',
      answeredWith: [first.message],
    },
  ]);
});

test('it leaves a message of a session the caller cannot see out of the messages answered with it', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const hiddenSession = toSessionID('s-hidden');
  const requests = ctx.buildRequests();

  await ctx.store.writeMessage(
    buildMockMessageRecord({
      id: toMessageID('m-read'),
      atcID: session.id,
      agentSessionID: toAgentSessionID('agent-shared'),
      from: 'owner',
      text: 'read this',
      sentAt: 1,
    }),
  );

  await ctx.store.writeMessage(
    buildMockMessageRecord({
      id: toMessageID('m-visible'),
      atcID: session.id,
      agentSessionID: toAgentSessionID('agent-shared'),
      sentAt: 2,
    }),
  );

  await ctx.store.writeMessage(
    buildMockMessageRecord({
      id: toMessageID('m-hidden'),
      atcID: hiddenSession,
      agentSessionID: toAgentSessionID('agent-shared'),
      sentAt: 3,
    }),
  );

  await ctx.store.updateMessagesAnswered(
    [toMessageID('m-read'), toMessageID('m-visible'), toMessageID('m-hidden')],
    { atcID: session.id, agentSessionID: toAgentSessionID('agent-shared') },
    { answer: 'both', at: ctx.clock.now(), turn: 't-1' },
  );

  ctx.hidden.add(hiddenSession);

  const read = await requests.applyMessageGet(
    { message: toMessageID('m-read'), waitMs: 0 },
    ctx.daemon,
  );

  expect(read).toMatchObject({ turn: 't-1', answeredWith: ['m-visible'] });
});

test('it rejects message.get for a message of a session the caller cannot see as bad_args', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  ctx.hidden.add(session.id);

  expect(
    requests.applyMessageGet({ message: toMessageID(sent.message), waitMs: 0 }, ctx.daemon),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it reads an unanswered message back through message.get with its reason and turn', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  await ctx.store.updateMessagesUnanswered(
    [toMessageID(sent.message)],
    { atcID: session.id },
    { reason: 'error', at: ctx.clock.now(), turn: 't-9' },
  );

  const read = await requests.applyMessageGet(
    { message: toMessageID(sent.message), waitMs: 0 },
    ctx.daemon,
  );

  expect(read).toStrictEqual({
    message: sent.message,
    session: session.id,
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
    text: 'hello',
    status: 'unanswered',
    sentAt: expect.any(Number),
    unansweredAt: expect.any(Number),
    unansweredReason: 'error',
    turn: 't-9',
    answeredWith: [],
  });
});

test('it holds message.get for the wait the request gives until the message status changes', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  const pending = requests.applyMessageGet(
    { message: toMessageID(sent.message), waitMs: 10_000 },
    ctx.daemon,
  );

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
  });

  requests.applyTap({ session: session.id, notices: false }, ctx.daemon);

  await requests.applyMessageAck(
    { session: session.id, message: toMessageID(sent.message) },
    ctx.daemon,
  );

  const read = await pending;

  expect(read.status).toBe('delivered');
});

test('it answers message.get with the unchanged status once the wait the request gives ends', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const requests = ctx.buildRequests();

  const sent = await requests.applySessionMessage(
    { session: session.id, text: 'hello' },
    ctx.daemon,
    null,
  );

  const pending = requests.applyMessageGet(
    { message: toMessageID(sent.message), waitMs: 300 },
    ctx.daemon,
  );

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([300]);
  });

  ctx.clock.advance(300);

  const read = await pending;

  expect(read.status).toBe('queued');
});

test('it records the calling session as the sender to notify of the answer', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const requests = ctx.buildRequests({ callerSession: sender.id });

  const sent = await requests.applySessionMessage(
    { session: recipient.id, text: 'check the tide tables' },
    ctx.daemon,
    null,
  );

  const stored = await ctx.store.readMessageByID(toMessageID(sent.message));

  expect(stored?.senderSession).toBe(sender.id);
});

test('it records no sender to notify for a message whose from names the session but whose caller runs in none', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const requests = ctx.buildRequests({ helloClient: 'script' });

  const sent = await requests.applySessionMessage(
    { session: recipient.id, text: 'check the logs', from: sender.id },
    ctx.daemon,
    null,
  );

  const stored = await ctx.store.readMessageByID(toMessageID(sent.message));

  expect(stored?.senderSession).toBeUndefined();
});

test('it records no sender to notify for a message sent with notice false', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const requests = ctx.buildRequests({ callerSession: sender.id });

  const sent = await requests.applySessionMessage(
    { session: recipient.id, text: 'the nightly sweep found two stale branches', notice: false },
    ctx.daemon,
    null,
  );

  const stored = await ctx.store.readMessageByID(toMessageID(sent.message));

  expect(stored?.senderSession).toBeUndefined();
});

test.each([
  [
    'a request that acts as a principal, by the name beside it',
    {},
    { principal: 'client-7', name: 'Lantern Notes' },
    { kind: 'connector', client: 'client-7', name: 'Lantern Notes' },
  ],
  [
    'a request that acts as a principal without a name, by the principal',
    {},
    { principal: 'client-7', name: undefined },
    { kind: 'connector', client: 'client-7', name: 'client-7' },
  ],
  [
    'a connection that acts as a principal, by the principal',
    { principal: 'client-7' },
    null,
    { kind: 'connector', client: 'client-7', name: 'client-7' },
  ],
  [
    'a request that acts as a principal on a connection that gives a session, by the name beside it',
    { session: true },
    { principal: 'client-7', name: 'Lantern Notes' },
    { kind: 'connector', client: 'client-7', name: 'Lantern Notes' },
  ],
  [
    'a connection that gives a session, by that session',
    { session: true },
    null,
    { kind: 'session', name: 'harbor-refactor' },
  ],
  ['a connection that gives neither, as the owner', {}, null, { kind: 'owner', name: 'owner' }],
] as const)(
  'it labels a message from %s, whatever from the request gives',
  async (_caller, connection, as, sender) => {
    const ctx = await setupTest({ takesMessages: true });
    const target = await ctx.seed.session('target');
    const from = await ctx.seed.session('harbor-refactor');

    const identity = 'session' in connection ? { callerSession: from.id } : connection;
    const requests = ctx.buildRequests(identity);

    const sent = await requests.applySessionMessage(
      { session: target.id, text: 'check the tide tables', from: 'impostor' },
      ctx.daemon,
      as,
    );

    const read = await requests.applyMessageGet(
      { message: toMessageID(sent.message), waitMs: 0 },
      ctx.daemon,
    );

    const expected = sender.kind === 'session' ? { ...sender, session: from.id } : sender;

    expect([read.from, read.sender]).toStrictEqual([expected.name, expected]);
  },
);
