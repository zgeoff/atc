import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { encodeCursor } from '@atc/protocol';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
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
import { buildReadRequests } from './build-read-requests';
import { createEventSignal } from './create-event-signal';
import { createEventTrail } from './create-event-trail';
import { createIdempotencyLedger } from './create-idempotency-ledger';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-read-requests-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [
      buildStubHarnessAdapter({
        takesMessages: true,
        hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('c-1') }] },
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

  const eventSignal = createEventSignal(clock);
  const taps = createTapRegistry<TapClient>();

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
    updateBridgeThread: mock<(sessionID: SessionID, agentSessionID: string) => void>(),
    onAgentStarted: () => Promise.resolve(),
  });

  const trail = createEventTrail({ manager, store, clock, eventSignal });

  const daemon = buildStubDaemonContext({
    isSessionVisible: () => true,
    readEvents: (params) => trail.readEvents(params),
    readNote: (id, access) => trail.readNote(id, access),
    readAnswer: (id, access) => trail.readAnswer(id, access),
  });

  return {
    clock,
    messages,
    hooks,
    daemon,
    requests: buildReadRequests(),
    seed: {
      session: (name: string) =>
        manager.spawn({ cwd: temporaryDirectory.path, name, prompt: '', cols: 80, rows: 24 }),
    },
  };
}

test('it answers events.read with each message status change in order, the cursor of the last and no more', async () => {
  const ctx = await setupTest();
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

  const read = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  expect(read).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: session.id,
        name: 'one',
        kind: 'message-queued',
        detail: 'hello',
        message: sent.message,
      },
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: session.id,
        name: 'one',
        kind: 'message-delivered',
        detail: 'hello',
        message: sent.message,
      },
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: session.id,
        name: 'one',
        kind: 'message-answered',
        detail: 'done',
        message: sent.message,
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });
});

test('it wakes a waiting events.read when a message is queued', async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');
  const first = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const pending = ctx.requests.applyEventsRead(
    { cursor: first.cursor, limit: 50, waitMs: 10_000 },
    ctx.daemon,
  );

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
  });

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'hello',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  const woken = await pending;

  expect(woken.events).toStrictEqual([
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: session.id,
      name: 'one',
      kind: 'message-queued',
      detail: 'hello',
      message: sent.message,
    },
  ]);
});

test("it limits events.read to one session's events", async () => {
  const ctx = await setupTest();
  const one = await ctx.seed.session('one');
  const two = await ctx.seed.session('two');

  await ctx.messages.writeSessionMessage({
    sessionID: one.id,
    caller: { kind: 'owner' },
    text: 'to one',
    keyed: null,
    access: null,
    senderSession: null,
  });

  await ctx.messages.writeSessionMessage({
    sessionID: two.id,
    caller: { kind: 'owner' },
    text: 'to two',
    keyed: null,
    access: null,
    senderSession: null,
  });

  const read = await ctx.requests.applyEventsRead(
    { session: two.id, limit: 50, waitMs: 0 },
    ctx.daemon,
  );

  expect(read).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: two.id,
        name: 'two',
        kind: 'message-queued',
        detail: 'to two',
        message: expect.toBeString(),
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });
});

test("it wakes a held events.read only for the filtered session's event", async () => {
  const ctx = await setupTest();
  const one = await ctx.seed.session('one');
  const two = await ctx.seed.session('two');
  const first = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const pending = ctx.requests.applyEventsRead(
    { cursor: first.cursor, session: two.id, limit: 50, waitMs: 10_000 },
    ctx.daemon,
  );

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([10_000]);
  });

  await ctx.messages.writeSessionMessage({
    sessionID: one.id,
    caller: { kind: 'owner' },
    text: 'to one',
    keyed: null,
    access: null,
    senderSession: null,
  });

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: two.id,
    caller: { kind: 'owner' },
    text: 'to two',
    keyed: null,
    access: null,
    senderSession: null,
  });

  invariant(typeof sent === 'object');

  const woken = await pending;

  expect(woken.events).toStrictEqual([
    {
      cursor: expect.toBeString(),
      at: expect.toBeNumber(),
      session: two.id,
      name: 'two',
      kind: 'message-queued',
      detail: 'to two',
      message: sent.message,
    },
  ]);
});

test('it marks an events.read page that stopped before the end of the trail', async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');
  const start = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const sent: string[] = [];

  for (const text of ['a', 'b', 'c']) {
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

  const page = await ctx.requests.applyEventsRead(
    { cursor: start.cursor, limit: 2, waitMs: 0 },
    ctx.daemon,
  );

  expect(page).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: session.id,
        name: 'one',
        kind: 'message-queued',
        detail: 'a',
        message: sent[0],
      },
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: session.id,
        name: 'one',
        kind: 'message-queued',
        detail: 'b',
        message: sent[1],
      },
    ],
    cursor: expect.toBeString(),
    more: true,
  });
});

test('it marks the events.read page that reaches the end of the trail as the last', async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');
  const start = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const sent: string[] = [];

  for (const text of ['a', 'b', 'c']) {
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

  const page = await ctx.requests.applyEventsRead(
    { cursor: start.cursor, limit: 2, waitMs: 0 },
    ctx.daemon,
  );

  const rest = await ctx.requests.applyEventsRead(
    { cursor: page.cursor, limit: 2, waitMs: 0 },
    ctx.daemon,
  );

  expect(rest).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: session.id,
        name: 'one',
        kind: 'message-queued',
        detail: 'c',
        message: sent[2],
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });
});

test("it returns a note's whole text by the cursor of its event", async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'note', label: 'decision', text: 'y'.repeat(700) },
  });

  const read = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const [event] = read.events;

  invariant(event);

  const note = await ctx.requests.applyNoteGet({ note: event.cursor }, ctx.daemon);

  expect(event.detail).toBe(`${'y'.repeat(599)}…`);

  expect(note).toStrictEqual({
    note: event.cursor,
    at: event.at,
    session: session.id,
    name: 'one',
    label: 'decision',
    text: 'y'.repeat(700),
    complete: true,
  });
});

test("it returns a note's text cut at 64 KiB", async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'note', label: 'evidence', text: 'z'.repeat(70_000) },
  });

  const read = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const [event] = read.events;

  invariant(event);

  const note = await ctx.requests.applyNoteGet({ note: event.cursor }, ctx.daemon);

  expect(event.detail).toBe(`${'z'.repeat(599)}…`);
  expect(note.text).toBe(`${'z'.repeat(65_533)}…`);
});

test('it refuses a cursor at no trail row as an unknown note', async () => {
  const ctx = await setupTest();

  const cursor = encodeCursor({ kind: 'events', id: 999_999 });

  expect(ctx.requests.applyNoteGet({ note: cursor }, ctx.daemon)).rejects.toMatchObject({
    code: 'bad_args',
    message: `no note '${cursor}'`,
  });
});

test('it refuses the cursor of an event that is not a note as an unknown note', async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');

  await ctx.hooks.applyHookEvent({
    atcId: session.id,
    event: 'SessionStart',
    payload: { session_id: 'c-1' },
  });

  const event = await waitFor(async () => {
    const read = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

    invariant(read.events[0], 'no event yet');

    return read.events[0];
  });

  expect(ctx.requests.applyNoteGet({ note: event.cursor }, ctx.daemon)).rejects.toMatchObject({
    code: 'bad_args',
    message: `no note '${event.cursor}'`,
  });
});

test("it returns a message's whole answer by the cursor of its answered event", async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');

  const answer = 'The parser keeps tabs. '.repeat(40);

  const sent = await ctx.messages.writeSessionMessage({
    sessionID: session.id,
    caller: { kind: 'owner' },
    text: 'does the parser keep tabs?',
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

  const read = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const event = read.events.find((entry) => entry.kind === 'message-answered');

  invariant(event);

  const got = await ctx.requests.applyAnswerGet({ answer: event.cursor }, ctx.daemon);

  expect(event.detail).toBe(`${answer.slice(0, 599)}…`);

  expect(got).toStrictEqual({
    answer: event.cursor,
    at: event.at,
    session: session.id,
    name: 'one',
    message: sent.message,
    text: answer,
    complete: true,
  });
});

test('it refuses the cursor of an event that is not an answered message as an unknown answer', async () => {
  const ctx = await setupTest();
  const session = await ctx.seed.session('one');

  await ctx.hooks.applyNote({
    atcId: session.id,
    event: 'Note',
    payload: { kind: 'note', label: 'progress', text: 'halfway through the parser' },
  });

  const read = await ctx.requests.applyEventsRead({ limit: 50, waitMs: 0 }, ctx.daemon);

  const [event] = read.events;

  invariant(event);

  expect(ctx.requests.applyAnswerGet({ answer: event.cursor }, ctx.daemon)).rejects.toMatchObject({
    code: 'bad_args',
    message: `no answer '${event.cursor}'`,
  });
});

test('it answers session.readFull with the rows, the cursor and more of the daemon read', async () => {
  const ctx = await setupTest();

  const answer = await ctx.requests.applySessionReadFull(
    { session: toSessionID('s-1'), limit: 50 },
    buildStubDaemonContext({
      isSessionVisible: () => true,
      loadFullTranscript: () => Promise.resolve({ rows: [], cursor: 'c-1', more: false }),
    }),
  );

  expect(answer).toStrictEqual({ rows: [], cursor: 'c-1', more: false });
});

test('it answers session.readFull for a session out of view as for one that does not exist', async () => {
  const ctx = await setupTest();

  const outcome = ctx.requests.applySessionReadFull(
    { session: toSessionID('s-1'), limit: 50 },
    buildStubDaemonContext({
      isSessionVisible: () => false,
      loadFullTranscript: () => Promise.resolve({ rows: [], cursor: 'c-1', more: false }),
    }),
  );

  expect(outcome).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it refuses session.export for an agent whose log atc cannot read', async () => {
  const ctx = await setupTest();

  const outcome = ctx.requests.applySessionExport(
    { session: toSessionID('s-1') },
    buildStubDaemonContext({
      isSessionVisible: () => true,
      exportSessionLog: () => Promise.resolve('unsupported'),
    }),
  );

  expect(outcome).rejects.toMatchObject({ code: 'unsupported' });
});
