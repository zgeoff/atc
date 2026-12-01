import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildStubAttentionAdapter } from '@atc/daemon/test-utils/build-stub-attention-adapter';
import { buildStubTargets } from '@atc/daemon/test-utils/build-stub-targets';
import { startTestDaemon } from '@atc/daemon/test-utils/start-test-daemon';
import { buildStubFleetCaller } from '@atc/fleet-api/test-utils/build-stub-fleet-caller';
import { createDaemonClient } from '@atc/protocol/client';
import { startStubStalledClient } from '@atc/protocol/test-utils/start-stub-stalled-client';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTestFleetClient } from '../test-utils/create-test-fleet-client';
import { createTransportCaller } from './create-transport-caller';
import { readEventTexts } from './read-event-texts';
import { runTool } from './run-tool';

async function setupTest() {
  const daemon = await startTestDaemon({ prefix: 'atc-read-event-texts-' });

  const caller = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  return { caller };
}

test('it adds the whole text of each note to its event and passes the rest of the page through', async () => {
  const texts: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    c1: { text: 'whole one', complete: true },
    'pc.0a1b2c3d.c3': { text: 'preview only', complete: false },
  };

  const caller = buildStubFleetCaller({
    answer: (request) => ({
      note: 'n',
      at: 0,
      session: 's',
      name: null,
      label: 'l',
      text: '',
      complete: false,
      ...texts[String(request.params?.['note'])],
    }),
  });

  const page = await readEventTexts(createTestFleetClient(caller), {
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'whole',
        label: 'l',
      },
      { cursor: 'c2', at: 2, session: 's2', name: 'two', kind: 'done', detail: null },
      {
        cursor: 'c3',
        at: 3,
        session: 's2',
        name: 'two',
        kind: 'note',
        detail: 'preview only',
        label: 'l',
        note: 'pc.0a1b2c3d.c3',
      },
    ],
    cursor: 'c3',
    more: false,
    unavailable: ['cloud'],
    started: ['pc'],
    truncated: ['pc'],
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'whole',
        label: 'l',
        text: 'whole one',
        complete: true,
      },
      { cursor: 'c2', at: 2, session: 's2', name: 'two', kind: 'done', detail: null },
      {
        cursor: 'c3',
        at: 3,
        session: 's2',
        name: 'two',
        kind: 'note',
        detail: 'preview only',
        label: 'l',
        note: 'pc.0a1b2c3d.c3',
        text: 'preview only',
        complete: false,
      },
    ],
    cursor: 'c3',
    more: false,
    unavailable: ['cloud'],
    started: ['pc'],
    truncated: ['pc'],
  });

  expect(caller.requests).toStrictEqual([
    { method: 'note.get', params: { note: 'c1' } },
    { method: 'note.get', params: { note: 'pc.0a1b2c3d.c3' } },
  ]);
});

test('it stops the page before the first note whose text would carry it past 64 KiB', async () => {
  const texts: Readonly<Record<string, string>> = {
    c1: 'a'.repeat(40_000),
    c2: 'b'.repeat(25_536),
    c4: 'c',
  };

  const caller = buildStubFleetCaller({
    answer: (request) => ({
      note: 'n',
      at: 0,
      session: 's',
      name: null,
      label: 'l',
      text: texts[String(request.params?.['note'])],
      complete: true,
    }),
  });

  const page = await readEventTexts(createTestFleetClient(caller), {
    events: [
      { cursor: 'c1', at: 1, session: 's1', name: null, kind: 'note', detail: 'a', label: 'l' },
      { cursor: 'c2', at: 2, session: 's2', name: null, kind: 'note', detail: 'b', label: 'l' },
      { cursor: 'c3', at: 3, session: 's2', name: null, kind: 'done', detail: null },
      { cursor: 'c4', at: 4, session: 's1', name: null, kind: 'note', detail: 'c', label: 'l' },
      { cursor: 'c5', at: 5, session: 's1', name: null, kind: 'done', detail: null },
    ],
    cursor: 'c5',
    more: false,
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'a',
        label: 'l',
        text: 'a'.repeat(40_000),
        complete: true,
      },
      {
        cursor: 'c2',
        at: 2,
        session: 's2',
        name: null,
        kind: 'note',
        detail: 'b',
        label: 'l',
        text: 'b'.repeat(25_536),
        complete: true,
      },
      { cursor: 'c3', at: 3, session: 's2', name: null, kind: 'done', detail: null },
    ],
    cursor: 'c3',
    more: true,
  });

  expect(caller.requests).toStrictEqual([
    { method: 'note.get', params: { note: 'c1' } },
    { method: 'note.get', params: { note: 'c2' } },
    { method: 'note.get', params: { note: 'c4' } },
  ]);
});

test('it adds the whole answer of each message-answered event, read by its handle when it holds one', async () => {
  const answers: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    c1: { text: 'the lexer keeps tabs', complete: true },
    'pc.0a1b2c3d.c3': { text: 'an old preview', complete: false },
  };

  const caller = buildStubFleetCaller({
    answer: (request) => ({
      answer: 'a',
      at: 0,
      session: 's',
      name: null,
      message: 'm',
      text: '',
      complete: false,
      ...answers[String(request.params?.['answer'])],
    }),
  });

  const page = await readEventTexts(createTestFleetClient(caller), {
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'message-answered',
        message: 'm-1',
        detail: 'the lexer',
      },
      {
        cursor: 'c2',
        at: 2,
        session: 's1',
        name: null,
        kind: 'message-delivered',
        message: 'm-2',
        detail: 'and the parser?',
      },
      {
        cursor: 'c3',
        at: 3,
        session: 's2',
        name: 'two',
        kind: 'message-answered',
        message: 'm-3',
        detail: 'an old preview',
        answer: 'pc.0a1b2c3d.c3',
      },
    ],
    cursor: 'c3',
    more: false,
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'message-answered',
        message: 'm-1',
        detail: 'the lexer',
        text: 'the lexer keeps tabs',
        complete: true,
      },
      {
        cursor: 'c2',
        at: 2,
        session: 's1',
        name: null,
        kind: 'message-delivered',
        message: 'm-2',
        detail: 'and the parser?',
      },
      {
        cursor: 'c3',
        at: 3,
        session: 's2',
        name: 'two',
        kind: 'message-answered',
        message: 'm-3',
        detail: 'an old preview',
        answer: 'pc.0a1b2c3d.c3',
        text: 'an old preview',
        complete: false,
      },
    ],
    cursor: 'c3',
    more: false,
  });

  expect(caller.requests).toStrictEqual([
    { method: 'answer.get', params: { answer: 'c1' } },
    { method: 'answer.get', params: { answer: 'pc.0a1b2c3d.c3' } },
  ]);
});

test('it stops the page before the first answer whose text would carry it past 64 KiB', async () => {
  const answers: Readonly<Record<string, string>> = {
    c1: 'a'.repeat(40_000),
    c2: 'b'.repeat(25_536),
    c4: 'c',
  };

  const caller = buildStubFleetCaller({
    answer: (request) => ({
      answer: 'a',
      at: 0,
      session: 's',
      name: null,
      message: 'm',
      text: answers[String(request.params?.['answer'])],
      complete: true,
    }),
  });

  const page = await readEventTexts(createTestFleetClient(caller), {
    events: [
      { cursor: 'c1', at: 1, session: 's1', kind: 'message-answered', message: 'm-1', detail: 'a' },
      { cursor: 'c2', at: 2, session: 's2', kind: 'message-answered', message: 'm-2', detail: 'b' },
      { cursor: 'c3', at: 3, session: 's2', kind: 'done', detail: null },
      { cursor: 'c4', at: 4, session: 's1', kind: 'message-answered', message: 'm-3', detail: 'c' },
      { cursor: 'c5', at: 5, session: 's1', kind: 'done', detail: null },
    ],
    cursor: 'c5',
    more: false,
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        kind: 'message-answered',
        message: 'm-1',
        detail: 'a',
        text: 'a'.repeat(40_000),
        complete: true,
      },
      {
        cursor: 'c2',
        at: 2,
        session: 's2',
        kind: 'message-answered',
        message: 'm-2',
        detail: 'b',
        text: 'b'.repeat(25_536),
        complete: true,
      },
      { cursor: 'c3', at: 3, session: 's2', kind: 'done', detail: null },
    ],
    cursor: 'c3',
    more: true,
  });
});

test('it counts note texts and answers against one 64 KiB budget', async () => {
  const caller = buildStubFleetCaller({
    answer: (request) =>
      request.method === 'note.get'
        ? {
            note: 'n',
            at: 0,
            session: 's',
            name: null,
            label: 'l',
            text: 'n'.repeat(40_000),
            complete: true,
          }
        : {
            answer: 'a',
            at: 0,
            session: 's',
            name: null,
            message: 'm',
            text: 'a'.repeat(30_000),
            complete: true,
          },
  });

  const page = await readEventTexts(createTestFleetClient(caller), {
    events: [
      { cursor: 'c1', at: 1, session: 's1', kind: 'note', label: 'l', detail: 'n' },
      { cursor: 'c2', at: 2, session: 's1', kind: 'message-answered', message: 'm-1', detail: 'a' },
    ],
    cursor: 'c2',
    more: false,
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        kind: 'note',
        label: 'l',
        detail: 'n',
        text: 'n'.repeat(40_000),
        complete: true,
      },
    ],
    cursor: 'c1',
    more: true,
  });
});

test('it keeps an answered event whose answer read fails with its preview and the refusal', async () => {
  const ctx = await setupTest();

  const page = await readEventTexts(createTestFleetClient(ctx.caller), {
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'message-answered',
        message: 'm-1',
        detail: 'gone',
      },
    ],
    cursor: 'c1',
    more: false,
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'message-answered',
        message: 'm-1',
        detail: 'gone',
        textError: "bad_args: no answer 'c1'",
      },
    ],
    cursor: 'c1',
    more: false,
  });
});

test('it keeps a note whose text read fails with its preview and the refusal', async () => {
  const ctx = await setupTest();

  const page = await readEventTexts(createTestFleetClient(ctx.caller), {
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'gone',
        label: 'l',
      },
    ],
    cursor: 'c1',
    more: false,
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'gone',
        label: 'l',
        textError: "bad_args: no note 'c1'",
      },
    ],
    cursor: 'c1',
    more: false,
  });
});

test('it gives a note whose text read outlasts the deadline a timeout and stops the page after it', async () => {
  const clock = buildStubClock(0);

  const caller = buildStubFleetCaller({
    answer: () => Promise.withResolvers<Readonly<Record<string, unknown>>>().promise,
  });

  const reading = readEventTexts(
    createTestFleetClient(caller),
    {
      events: [
        {
          cursor: 'c1',
          at: 1,
          session: 's1',
          name: null,
          kind: 'note',
          detail: 'slow',
          label: 'l',
        },
        { cursor: 'c2', at: 2, session: 's2', name: null, kind: 'done', detail: null },
        {
          cursor: 'c3',
          at: 3,
          session: 's1',
          name: null,
          kind: 'note',
          detail: 'next',
          label: 'l',
        },
      ],
      cursor: 'c3',
      more: false,
    },
    100,
    clock,
  );

  clock.advance(100);

  const page = await reading;

  await waitFor(() => {
    expect(caller.requests).toStrictEqual([{ method: 'note.get', params: { note: 'c1' } }]);
  });

  expect(page).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'slow',
        label: 'l',
        textError: 'timeout: the text did not arrive within 100 ms',
      },
      { cursor: 'c2', at: 2, session: 's2', name: null, kind: 'done', detail: null },
    ],
    cursor: 'c2',
    more: true,
  });
});

test('it keeps a note text that arrives just inside the deadline', () => {
  const clock = buildStubClock(0);
  const held = Promise.withResolvers<Readonly<Record<string, unknown>>>();
  const caller = buildStubFleetCaller({ answer: () => held.promise });

  const reading = readEventTexts(
    createTestFleetClient(caller),
    {
      events: [
        {
          cursor: 'c1',
          at: 1,
          session: 's1',
          name: null,
          kind: 'note',
          detail: 'slow',
          label: 'l',
        },
      ],
      cursor: 'c1',
      more: false,
    },
    100,
    clock,
  );

  clock.advance(99);

  held.resolve({
    note: 'n',
    at: 0,
    session: 's',
    name: null,
    label: 'l',
    text: 'in time',
    complete: true,
  });

  expect(reading).resolves.toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'slow',
        label: 'l',
        text: 'in time',
        complete: true,
      },
    ],
    cursor: 'c1',
    more: false,
  });
});

test('it reads the whole text of only the notes of sessions a principal may see in one events read', async () => {
  const harnesses: string[] = [];

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(
        [
          { id: 'local', provider: 'local-pty', options: {} },
          { id: 'box', provider: 'local-pty', options: { size: 2 } },
        ],
        { spawned: harnesses },
      ),
      defaultTarget: 'local',
      targetErrors: [],
      principals: new Map([['client-a', ['local']]]),
    }),
  });

  const caller = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Note',
    payload: { kind: 'note', label: 'l', text: 'secret plan' },
  });

  await daemon.sendHookLines({
    atcId: shown,
    event: 'Note',
    payload: { kind: 'note', label: 'l', text: 'open plan' },
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain('open plan');
    expect(JSON.stringify(owner)).toContain('secret plan');
  });

  const read = await runTool(
    createTestFleetClient(caller, { id: 'client-a', name: 'Lantern Notes' }),
    'atc_events_read',
    {},
    { callerSessionID: null },
  );

  expect(read.text).not.toContain('secret plan');
  expect(read.text).not.toContain(hidden);

  expect(read.structured).toMatchObject({
    events: [{ kind: 'note', session: shown, text: 'open plan', complete: true }],
    more: false,
  });
});

test('it reads the first of many large notes a principal may see while another connection never reads', async () => {
  const harnesses: string[] = [];

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets([{ id: 'local', provider: 'local-pty', options: {} }], {
        spawned: harnesses,
      }),
      defaultTarget: 'local',
      targetErrors: [],
      principals: new Map([['client-a', ['local']]]),
    }),
  });

  const caller = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  // The daemon's output to this connection backs up because it stops reading after the handshake answer.
  const slow = await startStubStalledClient(daemon.socketPath, 'atc/test-build');

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  await daemon.sendHookLines(
    ...Array.from({ length: 50 }, (_, index) => ({
      atcId: shown,
      event: 'Note',
      payload: { kind: 'note', label: 'l', text: String(index).padEnd(60_000, 'x') },
    })),
  );

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { limit: 50 });

    expect(owner['events']).toBeArrayOfSize(50);
  });

  const read = await runTool(
    createTestFleetClient(caller, { id: 'client-a', name: 'Lantern Notes' }),
    'atc_events_read',
    { limit: 50 },
    { callerSessionID: null },
  );

  expect(slow.chunks).toBeArrayOfSize(1);

  expect(read.structured).toMatchObject({
    events: [{ kind: 'note', session: shown, text: '0'.padEnd(60_000, 'x'), complete: true }],
    more: true,
  });
});
