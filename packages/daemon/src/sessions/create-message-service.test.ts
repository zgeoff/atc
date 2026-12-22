import { Database } from 'bun:sqlite';
import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getString } from '@atc/core/test-utils/get-string';
import { PROTOCOL_V } from '@atc/protocol/wire';
import type { EventMsg } from '@atc/protocol/wire';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { updateEndedFleetMessages } from '../fleet/update-ended-fleet-messages';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createEventSignal } from '../transport/create-event-signal';
import { createEventTrail } from '../transport/create-event-trail';
import { createIdempotencyLedger } from '../transport/create-idempotency-ledger';
import type { TapClient } from '../types';
import { createHookIntake } from './create-hook-intake';
import { createMessageService } from './create-message-service';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createTapRegistry } from './create-tap-registry';

interface SetupTestConfig {
  readonly takesMessages: boolean;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-message-service-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(100_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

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

  const recorder = buildStubLog();

  manager.log = recorder.log;

  const emitted: EventMsg[] = [];

  const ended = new Set<SessionID>();

  const taps = createTapRegistry<TapClient>();
  const eventSignal = createEventSignal(clock);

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
    isProcessEnded: (id) => ended.has(id),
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
    emitEvent,
    findHookScope: () => null,
    updateBridgeThread: () => {},
    onAgentStarted: () => Promise.resolve(),
  });

  const trail = createEventTrail({ manager, store, clock, eventSignal });

  return {
    directory: temporaryDirectory.path,
    dbPath,
    store,
    clock,
    manager,
    lines: recorder.lines,
    emitted,
    ended,
    taps,
    messages,
    trail,
    openTap: (sessionID: SessionID) => {
      const inbox: { readonly message: string; readonly text: string; readonly sentAt: number }[] =
        [];

      const client: TapClient = {
        sendEvent: (event) => {
          if (event.ev === 'InboxMessage') {
            const message = getString(event, 'message');

            inbox.push({
              message,
              text: getString(event, 'text'),
              sentAt: Number(event['sentAt']),
            });

            ignoreRejection(
              messages.ackMessage(client, sessionID, toMessageID(message), null),
              'the test checks what the acknowledgement changes',
            );
          }
        },
      };

      messages.attachTap(client, sessionID, null, false);

      return { client, inbox };
    },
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

test('it queues a message to a live session that takes messages', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'check the build',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  const stored = await ctx.store.readMessageByID(toMessageID(answer.message));

  expect(answer.message).toStartWith('m-');
  expect(answer.status).toBe('queued');
  expect(stored).toMatchObject({ atcID: session.id, text: 'check the build', status: 'queued' });
});

test('it broadcasts the status of a message it writes', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(ctx.emitted).toPartiallyContain({ ev: 'SessionMessage', sessionID: session.id });
});

test('it refuses a message to a session the daemon does not hold as missing', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: toSessionID('s-gone'),
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toBe('missing');
});

test('it refuses a message to a session whose agent takes none as unsupported', async () => {
  const ctx = await setupTest({ takesMessages: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toBe('unsupported');
});

test('it refuses a message to a started session that has gone without a tap past the grace window', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.startedSession('worker');

  ctx.clock.advance(15_000);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toBe('no_tap');
});

test('it answers a retried keyed send with the first message and writes it once', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const first = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: { key: 'k-1', payloadHash: 'h-1' },
    access: null,
    senderSession: null,
  });

  const second = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: { key: 'k-1', payloadHash: 'h-1' },
    access: null,
    senderSession: null,
  });

  const pending = await ctx.store.readPendingMessages({ atcID: session.id });

  expect(second).toStrictEqual(first);
  expect(pending).toHaveLength(1);
});

test('it hands a queued message to the tap that attaches', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.drainSessionInbox(session.id);

  expect(tap.sendEvent).toHaveBeenCalledWith(
    expect.objectContaining({ ev: 'InboxMessage', sessionID: session.id }),
  );
});

test('it closes the inbox of the tap a new tap replaces', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const first = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(first, session.id, null, false);
  ctx.messages.attachTap({ sendEvent: mock<TapClient['sendEvent']>() }, session.id, null, false);

  expect(first.sendEvent).toHaveBeenCalledWith({
    version: PROTOCOL_V,
    ev: 'InboxClosed',
    sessionID: session.id,
    reason: 'replaced',
  });
});

test('it refuses a tap for a session whose agent takes no messages', async () => {
  const ctx = await setupTest({ takesMessages: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  expect(
    ctx.messages.attachTap({ sendEvent: mock<TapClient['sendEvent']>() }, session.id, null, false),
  ).toBe('unsupported');
});

test('it marks a tapped message delivered when the tap acks it', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  const acked = await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

  expect(acked).toMatchObject({ id: answer.message, status: 'delivered' });
});

test('it rejects the ack and keeps the message queued when its trail entry fails to write', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  const db = new Database(ctx.dbPath);

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse_message_trail BEFORE INSERT ON events WHEN NEW.event = 'SessionMessage' BEGIN SELECT RAISE(ABORT, 'the trail refuses the entry'); END",
  );

  const emittedBefore = ctx.emitted.length;

  await expect(
    ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null),
  ).rejects.toThrow('the trail refuses the entry');

  const stored = await ctx.store.readMessageByID(toMessageID(answer.message));

  expect(stored).toMatchObject({ status: 'queued' });
  expect(ctx.emitted).toHaveLength(emittedBefore);
});

test('it refuses an ack from a client that is not the tap of the session', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  ctx.messages.attachTap({ sendEvent: mock<TapClient['sendEvent']>() }, session.id, null, false);

  const acked = await ctx.messages.ackMessage(
    { sendEvent: mock<TapClient['sendEvent']>() },
    session.id,
    toMessageID('m-1'),
    null,
  );

  expect(acked).toBe('not_tapping');
});

test('it marks each delivered message unanswered when the process of its session ends', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);
  await ctx.messages.updateEndedSessionMessages(session);

  const stored = await ctx.store.readMessageByID(toMessageID(answer.message));

  expect(stored?.status).toBe('unanswered');
});

test('it drains pending messages to a tap in the order they were sent', async () => {
  const ctx = await setupTest({ takesMessages: true });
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

  const tap = ctx.openTap(session.id);

  await waitFor(() => {
    expect<unknown[]>(tap.inbox).toStrictEqual([
      { message: sent[0], text: 'one', sentAt: expect.any(Number) },
      { message: sent[1], text: 'two', sentAt: expect.any(Number) },
      { message: sent[2], text: 'three', sentAt: expect.any(Number) },
    ]);
  });
});

test('it drains two hundred pending messages to a tap with zero loss', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const sent: string[] = [];

  for (let index = 0; index < 200; index++) {
    const answer = await ctx.messages.writeSessionMessage({
      sessionID: session.id,
      caller: { kind: 'owner' },
      text: `message ${index}`,
      keyed: null,
      access: null,
      senderSession: null,
    });

    invariant(typeof answer === 'object');

    sent.push(answer.message);
  }

  const tap = ctx.openTap(session.id);

  await waitFor(
    () => {
      expect(tap.inbox.map((entry) => entry.message)).toStrictEqual(sent);
    },
    { timeoutMs: 4000, progress: () => tap.inbox.length },
  );
});

test('it hands a tap the inbox message with its sender and text', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const events: EventMsg[] = [];

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  ctx.messages.attachTap(
    {
      sendEvent: (event) => {
        events.push(event);
      },
    },
    session.id,
    null,
    false,
  );

  await waitFor(() => {
    expect(events).toStrictEqual([
      {
        version: PROTOCOL_V,
        ev: 'InboxMessage',
        sessionID: session.id,
        message: answer.message,
        from: 'owner',
        sender: { kind: 'owner', name: 'owner' },
        text: 'hello',
        sentAt: expect.any(Number),
      },
    ]);
  });
});

test('it streams a message queued while the tap is connected', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = ctx.openTap(session.id);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'live',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  await waitFor(() => {
    expect(tap.inbox).toStrictEqual([
      { message: answer.message, text: 'live', sentAt: expect.any(Number) },
    ]);
  });
});

test('it sends a tap one pending message at a time and the next once the tap acks it', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const sent: string[] = [];

  for (let index = 0; index < 3; index++) {
    const answer = await ctx.messages.writeSessionMessage({
      sessionID: session.id,
      caller: { kind: 'owner' },
      text: `${index}`.padEnd(1500, 'x'),
      keyed: null,
      access: null,
      senderSession: null,
    });

    invariant(typeof answer === 'object');

    sent.push(answer.message);
  }

  const received: string[] = [];

  const tap: TapClient = {
    sendEvent: (event) => {
      if (event.ev === 'InboxMessage') {
        received.push(getString(event, 'message'));
      }
    },
  };

  ctx.messages.attachTap(tap, session.id, null, false);

  await waitFor(() => {
    expect<unknown[]>(received).toStrictEqual([sent[0]]);
  });

  await ctx.messages.ackMessage(tap, session.id, toMessageID(sent[0] ?? ''), null);

  await waitFor(() => {
    expect<unknown[]>(received).toStrictEqual([sent[0], sent[1]]);
  });
});

test('it delivers pending messages to a new tap before a message queued at the same time', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const pending: string[] = [];

  for (let index = 0; index < 5; index++) {
    const answer = await ctx.messages.writeSessionMessage({
      sessionID: session.id,
      caller: { kind: 'owner' },
      text: `${index}`,
      keyed: null,
      access: null,
      senderSession: null,
    });

    invariant(typeof answer === 'object');

    pending.push(answer.message);
  }

  const tap = ctx.openTap(session.id);

  const live = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'live',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof live === 'object');

  await waitFor(() => {
    expect(tap.inbox.map((entry) => entry.message)).toStrictEqual([...pending, live.message]);
  });
});

test('it orders concurrently queued messages by their sent time', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = ctx.openTap(session.id);

  await Promise.all(
    Array.from({ length: 20 }, (_, index) => {
      ctx.clock.advance(1);

      return ctx.messages.writeSessionMessage({
        sessionID: session.id,
        caller: { kind: 'owner' },
        text: `${index}`,
        keyed: null,
        access: null,
        senderSession: null,
      });
    }),
  );

  await waitFor(() => {
    expect(tap.inbox).toHaveLength(20);
  });

  const sentAt = tap.inbox.map((entry) => entry.sentAt);

  expect(sentAt).toStrictEqual(sentAt.toSorted((left, right) => left - right));

  expect(tap.inbox.map((entry) => entry.text)).toStrictEqual(
    Array.from({ length: 20 }, (_, index) => `${index}`),
  );
});

test('it keeps the tap subscription when the same connection taps again', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);
  ctx.messages.attachTap(tap, session.id, null, false);

  expect(tap.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ ev: 'InboxClosed' }));
});

test('it broadcasts SessionMessage for an acked message', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

  expect(ctx.emitted).toContainEqual({
    version: PROTOCOL_V,
    ev: 'SessionMessage',
    sessionID: session.id,
    message: answer.message,
    status: 'delivered',
    from: 'owner',
    sender: { kind: 'owner', name: 'owner' },
    textPreview: 'hello',
    sentAt: expect.any(Number),
    deliveredAt: expect.any(Number),
  });
});

test('it answers a repeat ack with the current status', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

  const repeat = await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

  expect(repeat).toMatchObject({ id: answer.message, status: 'delivered' });
});

test('it broadcasts delivered once for a repeat ack', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);
  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

  expect(
    ctx.emitted.filter((event) => event.ev === 'SessionMessage' && event['status'] === 'delivered'),
  ).toHaveLength(1);
});

test('it records a repeated ack in the trail once', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);
  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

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
      message: toMessageID(answer.message),
    },
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: session.id,
      name: 'one',
      kind: 'message-delivered',
      detail: 'hello',
      message: toMessageID(answer.message),
    },
  ]);
});

test('it rejects an ack of an unknown message as unknown', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);

  const acked = await ctx.messages.ackMessage(tap, session.id, toMessageID('m-unknown'), null);

  expect(acked).toBe('unknown');
});

test('it marks a message unanswered as session_ended when its tap acks it after the process exited', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.manager.kill(session.id);

  ctx.ended.add(session.id);

  const acked = await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

  expect(acked).toMatchObject({ id: answer.message, status: 'unanswered' });
});

test('it keeps a queued message queued when the process exits', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  await ctx.messages.updateEndedSessionMessages(session);

  const stored = await ctx.store.readMessageByID(toMessageID(answer.message));

  expect(stored?.status).toBe('queued');
});

test('it marks a queued message unanswered as session_ended when the session is removed', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  await ctx.messages.updateEndedSessionMessages(session, true);

  const stored = await ctx.store.readMessageByID(toMessageID(answer.message));

  expect(stored).toMatchObject({ status: 'unanswered', unansweredReason: 'session_ended' });
});

test('it keeps a delivered message delivered when another session of the same agent session ends', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const first = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'first',
    prompt: '',
    resume: toAgentSessionID('agent-1'),
    cols: 80,
    rows: 24,
  });

  const second = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'second',
    prompt: '',
    resume: toAgentSessionID('agent-1'),
    cols: 80,
    rows: 24,
  });

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: second.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  ctx.messages.attachTap(tap, second.id, null, false);

  await ctx.messages.ackMessage(tap, second.id, toMessageID(answer.message), null);
  await ctx.messages.updateEndedSessionMessages(first, true);

  const stored = await ctx.store.readMessageByID(toMessageID(answer.message));

  expect(stored?.status).toBe('delivered');
});

test('it holds a message read open until the message status changes', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  const pending = ctx.messages.readMessage(toMessageID(answer.message), 10_000);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
  });

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.ackMessage(tap, session.id, toMessageID(answer.message), null);

  const view = await pending;

  expect(view).toMatchObject({
    session: session.id,
    record: { id: answer.message, text: 'hello', status: 'delivered' },
  });
});

test('it answers a held message read with the unchanged status once the wait ends', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  const pending = ctx.messages.readMessage(toMessageID(answer.message), 300);

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([300]);
  });

  ctx.clock.advance(300);

  const view = await pending;

  expect(view).toMatchObject({ record: { id: answer.message, status: 'queued' } });
});

test('it hands the sending session an unanswered notice when the recipient session ends', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const recipientTap = { sendEvent: mock<TapClient['sendEvent']>() };
  const notices: EventMsg[] = [];

  const senderTap: TapClient = {
    sendEvent: (event) => {
      if (event.ev === 'InboxNotice') {
        notices.push(event);
      }
    },
  };

  ctx.messages.attachTap(senderTap, sender.id, null, true);
  ctx.messages.attachTap(recipientTap, recipient.id, null, false);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'write the release notes',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.messages.ackMessage(recipientTap, recipient.id, toMessageID(sent.message), null);
  await ctx.messages.updateEndedSessionMessages(recipient);

  await waitFor(() => {
    expect(notices).toStrictEqual([
      {
        version: PROTOCOL_V,
        ev: 'InboxNotice',
        sessionID: sender.id,
        message: sent.message,
        from: recipient.id,
        status: 'unanswered',
        reason: 'session_ended',
        at: expect.any(Number),
      },
    ]);
  });
});

test('it hands the sending session one unanswered notice when the recipient of a queued message is removed', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const notices: EventMsg[] = [];

  const senderTap: TapClient = {
    sendEvent: (event) => {
      if (event.ev === 'InboxNotice') {
        notices.push(event);

        const message = toMessageID(getString(event, 'message'));

        ignoreRejection(
          ctx.messages.ackNotice(senderTap, sender.id, message),
          'the test checks what the acknowledgement changes',
        );
      }
    },
  };

  ctx.messages.attachTap(senderTap, sender.id, null, true);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'archive the old logs',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.messages.updateEndedSessionMessages(recipient, true);

  await waitFor(() => {
    expect(notices).toStrictEqual([
      {
        version: PROTOCOL_V,
        ev: 'InboxNotice',
        sessionID: sender.id,
        message: sent.message,
        from: recipient.id,
        status: 'unanswered',
        reason: 'session_ended',
        at: expect.any(Number),
      },
    ]);
  });

  const replay: EventMsg[] = [];

  ctx.messages.attachTap(
    {
      sendEvent: (event) => {
        replay.push(event);
      },
    },
    sender.id,
    null,
    true,
  );

  await ctx.messages.drainSessionInbox(sender.id);

  expect(replay).toStrictEqual([]);
  expect(notices).toHaveLength(1);
});

test('it hands one answer notice for a message the store settled while no daemon ran', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const sender = await ctx.seed.session('sender');
  const recipient = await ctx.seed.session('recipient');

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'tag the release',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.store.updateMessagesAnswered(
    [toMessageID(sent.message)],
    { atcID: recipient.id },
    { answer: 'the release is tagged', at: ctx.clock.now() },
  );

  const notices: EventMsg[] = [];

  ctx.messages.attachTap(
    {
      sendEvent: (event) => {
        if (event.ev === 'InboxNotice') {
          notices.push(event);
        }
      },
    },
    sender.id,
    null,
    true,
  );

  await waitFor(() => {
    expect(notices).toStrictEqual([
      {
        version: PROTOCOL_V,
        ev: 'InboxNotice',
        sessionID: sender.id,
        message: sent.message,
        from: recipient.id,
        status: 'answered',
        answer: 'the release is tagged',
        at: expect.any(Number),
      },
    ]);
  });
});

test('it reads a message the store does not hold as none', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const view = await ctx.messages.readMessage(toMessageID('m-gone'), 0);

  expect(view).toBeNull();
});

test('it reads a message under the live session it was sent to', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof answer === 'object');

  const view = await ctx.messages.readMessage(toMessageID(answer.message), 0);

  expect(view).toMatchObject({
    session: session.id,
    record: { id: answer.message, status: 'queued' },
    answeredWith: [],
  });
});

test('it marks a delivered message of a revivable session unanswered for its sender at boot and queues it for no tap', async () => {
  const ctx = await setupTest({ takesMessages: true });

  const sender = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'sender',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const recipient = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'recipient',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, recipient.id, null, false);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: recipient.id,
    caller: { kind: 'session', session: sender.id },
    text: 'prune the stale branches',
    keyed: null,
    access: null,
    senderSession: sender.id,
  });

  invariant(typeof answer === 'object');

  await ctx.messages.ackMessage(tap, recipient.id, toMessageID(answer.message), null);

  await ctx.store.writeFleet([
    buildMockFleetEntry({
      sessionID: recipient.id,
      agentSessionID: toAgentSessionID('agent-recipient'),
      agent: 'claude',
      target: 'local',
      targetIdentity: 'local-pty:test',
    }),
  ]);

  await updateEndedFleetMessages({
    manager: ctx.manager,
    store: ctx.store,
    messages: ctx.messages,
  });

  const stored = await ctx.store.readMessageByID(toMessageID(answer.message));
  const notices = await ctx.store.readPendingNotices(sender.id);
  const pending = await ctx.store.readPendingMessages({ atcID: recipient.id });

  expect(stored).toMatchObject({ status: 'unanswered', unansweredReason: 'session_ended' });
  expect(notices.map((record) => record.id)).toStrictEqual([toMessageID(answer.message)]);
  expect(pending).toStrictEqual([]);
});

test('it accepts a message for a session that has not reported SessionStart', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  ctx.clock.advance(60_000);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toStrictEqual({ message: expect.stringMatching(/^m-/u), status: 'queued' });
});

test('it queues a message to a started session within the start-up grace window', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.startedSession('one');

  ctx.clock.advance(14_999);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toStrictEqual({ message: expect.stringMatching(/^m-/u), status: 'queued' });
});

test('it refuses a message once the grace window passes with no tap ever attached', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.startedSession('one');

  ctx.clock.advance(15_000);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'late',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toBe('no_tap');
});

test('it accepts a message to a started session once a tap is connected', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.startedSession('one');

  ctx.messages.attachTap({ sendEvent: mock<TapClient['sendEvent']>() }, session.id, null, false);
  ctx.clock.advance(15_000);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toStrictEqual({ message: expect.stringMatching(/^m-/u), status: 'queued' });
});

test('it keeps queueing messages after the tap connection drops', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.startedSession('one');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);

  await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'while tapped',
    keyed: null,
    access: null,
    senderSession: null,
  });

  ctx.taps.detachAll(tap);
  ctx.clock.advance(15_000);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'after',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toStrictEqual({ message: expect.stringMatching(/^m-/u), status: 'queued' });
});

test('it refuses a message to a killed session as dead', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  await ctx.manager.kill(session.id);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toBe('dead');
});

test('it refuses a message to a session whose process died even after a tap attached', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('one');

  ctx.messages.attachTap({ sendEvent: mock<TapClient['sendEvent']>() }, session.id, null, false);

  await ctx.manager.kill(session.id);

  const answer = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  expect(answer).toBe('dead');
});

test.each([
  { kind: 'message-unanswered', owner: 'recipient' },
  { kind: 'notice-queued', owner: 'sender' },
] as const)('it logs a $kind trail entry the store refuses to record', async (row) => {
  const ctx = await setupTest({ takesMessages: true });

  const sessions = {
    sender: await ctx.seed.session('sender'),
    recipient: await ctx.seed.session('recipient'),
  };

  const recipientTap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(recipientTap, sessions.recipient.id, null, false);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: sessions.recipient.id,
    caller: { kind: 'session', session: sessions.sender.id },
    text: 'write the release notes',
    keyed: null,
    access: null,
    senderSession: sessions.sender.id,
  });

  invariant(typeof sent === 'object');

  await ctx.messages.ackMessage(
    recipientTap,
    sessions.recipient.id,
    toMessageID(sent.message),
    null,
  );

  const db = new Database(ctx.dbPath);

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  await ctx.messages.updateEndedSessionMessages(sessions.recipient);

  expect(ctx.lines).toSatisfyAny((line: string) =>
    line.startsWith(
      `atc trail event=unrecorded kind=${row.kind} session=${sessions[row.owner].id} error=SQLiteError`,
    ),
  );
});

test('it logs the messages of an ended session the store refuses to settle', async () => {
  const ctx = await setupTest({ takesMessages: true });
  const session = await ctx.seed.session('worker');

  const tap = { sendEvent: mock<TapClient['sendEvent']>() };

  ctx.messages.attachTap(tap, session.id, null, false);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'check the build',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  await ctx.messages.ackMessage(tap, session.id, toMessageID(sent.message), null);

  const db = new Database(ctx.dbPath);

  registerTestCleanup(() => {
    db.close();
  });

  db.run(
    "CREATE TRIGGER refuse BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
  );

  await ctx.messages.updateEndedSessionMessages(session);

  expect(ctx.lines).toSatisfyAny((line: string) =>
    line.startsWith(`atc ended-messages event=unrecorded session=${session.id} error=SQLiteError`),
  );
});
