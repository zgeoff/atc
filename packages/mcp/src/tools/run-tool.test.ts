import { expect, mock, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '@atc/core';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildStubHeadlessTurns } from '@atc/daemon/test-utils/build-stub-headless-turns';
import { buildStubMemoryProvider } from '@atc/daemon/test-utils/build-stub-memory-provider';
import { seedInterruptedKeyedSpawn } from '@atc/daemon/test-utils/seed-interrupted-keyed-spawn';
import { startTestDaemon } from '@atc/daemon/test-utils/start-test-daemon';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { buildStubFleetCaller } from '@atc/fleet-api/test-utils/build-stub-fleet-caller';
import { buildStubFleetClient } from '@atc/fleet-api/test-utils/build-stub-fleet-client';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { createDaemonClient } from '@atc/protocol/client';
import { buildMockSessionDescriptor } from '@atc/protocol/test-utils/build-mock-session-descriptor';
import { spawnNamedSession } from '@atc/protocol/test-utils/spawn-named-session';
import { startStubLegacyDaemon } from '@atc/protocol/test-utils/start-stub-legacy-daemon';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createTestFleetClient } from '../test-utils/create-test-fleet-client';
import { createTransportCaller } from './create-transport-caller';
import { runTool } from './run-tool';

async function setupTest() {
  const planSpawn = mock<NonNullable<ReturnType<typeof buildMockAgentAdapter>['planSpawn']>>(
    () => ({
      bin: 'sleep',
      args: ['30'],
    }),
  );

  const boxProvider = buildStubMemoryProvider({
    kind: 'host-like',
    capabilities: { suspend: true, destroy: true },
  });

  const stubProvider = buildStubMemoryProvider({
    kind: 'host-like',
    capabilities: { suspend: true, destroy: true },
  });

  const headless = buildStubHeadlessTurns();

  const daemon = await startTestDaemon({
    prefix: 'atc-run-tool-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter({
        takesMessages: true,
        planSpawn,
        headless: headless.headless,
      }),
      gitTransports: ['file'],
      homeDir: join(paths.directory, 'home'),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'test:local',
          provider: createStubExecutionProvider({
            kind: 'local-pty',
            startProcess: headless.startProcess,
          }),
        },
        {
          id: 'box',
          kind: boxProvider.kind,
          options: {},
          identity: 'test:box',
          provider: boxProvider,
        },
        {
          id: 'hosted',
          kind: stubProvider.kind,
          options: {},
          identity: 'test:hosted',
          provider: stubProvider,
        },
      ],

      // The daemon reads principals only at boot, so they are set here.
      principals: new Map([
        ['ops', ['box']],
        ['outsider', ['elsewhere']],
      ]),
    }),
  });

  const caller = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  return { caller, planSpawn, stubProvider, headless, daemon, directory: daemon.directory };
}

test('it sends stopOnly on a stop, which the router adds and the tool leaves out', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ stopped: true }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_stop',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    { method: 'session.kill', params: { session: 's1', stopOnly: true } },
  ]);
});

test.each([
  ['without stop', {}, true],
  ['with stop', { stop: true }, false],
])('it sends the forget guards the router sets, %s', async (_case, args, refuseLive) => {
  const caller = buildStubFleetCaller({
    answer: () => ({ confirmToken: 't1', expiresAt: 1 }),
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_forget',
    { session: 's1', ...args },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.forget',
      params: { session: 's1', refusePinned: true, refuseLive },
    },
  ]);
});

test.each([
  ['session_pinned', 'session_pinned: the session is pinned'],
  ['session_live', 'session_live: the session is live'],
] as const)('it words a forget refused as %s in plain language', async (code, text) => {
  const caller = buildStubFleetCaller({
    answer: () => {
      throw new AtcError(code, 'refused');
    },
  });

  const call = runTool(
    createTestFleetClient(caller),
    'atc_session_forget',
    { session: 's1' },
    { callerSessionID: null },
  );

  await expect(call).rejects.toThrow(text);
});

test('it mints a key for a spawn that holds none', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({ session: buildMockSessionDescriptor({ id: toSessionID('s-1') }) }),
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/work' },
    { callerSessionID: null },
  );

  expect(caller.requests[0]?.params?.['idempotencyKey']).toMatch(/^[0-9a-f-]{36}$/u);
});

test('it mints a key for a message that holds none', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ message: 'm1', status: 'queued' }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_message_send',
    { session: 's1', text: 'hi' },
    { callerSessionID: null },
  );

  expect(caller.requests[0]?.params?.['idempotencyKey']).toMatch(/^[0-9a-f-]{36}$/u);
});

test('it keeps the key a spawn call gives', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({ session: buildMockSessionDescriptor({ id: toSessionID('s-1') }) }),
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/work', idempotencyKey: 'mine' },
    { callerSessionID: null },
  );

  expect(caller.requests[0]?.params?.['idempotencyKey']).toBe('mine');
});

test('it falls back to a top-level spawn when a minted-key nested spawn names a gone session', async () => {
  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-1') });

  const caller = buildStubFleetCaller({
    answer: (request) => {
      if (request.params?.['parent'] !== undefined) {
        throw new AtcError('no_such_session', 'no session gone');
      }

      return { session: descriptor };
    },
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/work' },
    { callerSessionID: 'gone' },
  );

  expect(caller.requests.map((request) => request.params?.['parent'])).toStrictEqual([
    'gone',
    undefined,
  ]);

  expect(caller.requests[1]?.params?.['idempotencyKey']).toMatch(/^top-level:[0-9a-f]{64}$/u);
});

test('it spawns nothing top-level when the gone session belongs to a spawn its key already ran', async () => {
  const ctx = await setupTest();

  const params = {
    cwd: ctx.directory,
    name: '',
    prompt: '',
    idempotencyKey: 'k-1',
    cols: 100,
    rows: 30,
    parent: 'parent',
  };

  await ctx.daemon.stop();

  await seedInterruptedKeyedSpawn(ctx.daemon, {
    params,
    key: 'k-1',
    effectRef: 'spawned-before-restart',
    fleet: [
      buildMockFleetEntry({
        sessionID: toSessionID('spawned-before-restart'),
        cwd: ctx.directory,
        exited: true,
      }),
    ],
  });

  await ctx.daemon.restart();

  const transport = createTransportCaller(ctx.daemon.socketPath, ctx.daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => transport.stop());

  const relay = buildStubFleetCaller({
    answer: (request) => transport.sendRequest(request.method, request.params, request.principal),
  });

  const call = runTool(
    createTestFleetClient(relay),
    'atc_session_spawn',
    { cwd: ctx.directory, idempotencyKey: 'k-1' },
    { callerSessionID: 'parent' },
  );

  await expect(call).rejects.toMatchObject({
    code: 'no_such_session',
    data: { effectRef: 'spawned-before-restart' },
  });

  expect(relay.requests.map((request) => request.params?.['parent'])).toStrictEqual(['parent']);
});

test('it fails the daemons tool on a local router as an unknown method, which serves no daemons.list', async () => {
  const caller = buildStubFleetCaller();

  const call = runTool(
    createTestFleetClient(caller),
    'atc_daemons_list',
    {},
    { callerSessionID: null },
  );

  await expect(call).rejects.toMatchObject({
    code: 'unknown_method',
    message: "unknown method 'daemons.list'",
  });

  expect(caller.requests).toStrictEqual([]);
});

test('it gives a local client no daemon name for a recent-directories call', async () => {
  const stub = buildStubFleetClient();

  await runTool(
    stub.client,
    'atc_recent_dirs_list',
    { daemon: 'build-box' },
    { callerSessionID: null },
  );

  expect(stub.calls).toStrictEqual([{ method: 'dirs.list', input: {} }]);
});

test('it gives a local client no daemon name for a spawn', async () => {
  const stub = buildStubFleetClient();

  await runTool(
    stub.client,
    'atc_session_spawn',
    { cwd: '/work', daemon: 'build-box', idempotencyKey: 'k-1' },
    { callerSessionID: null },
  );

  expect(stub.calls).toStrictEqual([
    { method: 'session.spawn', input: { cwd: '/work', idempotencyKey: 'k-1' } },
  ]);
});

test('it gives a gateway client the daemon name of a recent-directories call', async () => {
  const stub = buildStubFleetClient({ hasDaemons: true });

  await runTool(
    stub.client,
    'atc_recent_dirs_list',
    { daemon: 'build-box' },
    { callerSessionID: null },
  );

  expect(stub.calls).toStrictEqual([{ method: 'dirs.list', input: { daemon: 'build-box' } }]);
});

test('it sends no sender of the call to the daemon, which labels the message itself', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ message: 'm1', status: 'queued' }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_message_send',
    { session: 's1', text: 'hello', from: 'impostor' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.message',
      params: { session: 's1', text: 'hello', idempotencyKey: expect.toBeString() },
    },
  ]);
});

test('it forwards a message wait to the daemon', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({
      message: 'm1',
      session: 's1',
      from: 'atc',
      text: 'hello',
      status: 'delivered',
      sentAt: 1,
      turn: null,
      answeredWith: [],
    }),
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_message_get',
    { message: 'm1', waitMs: 20_000 },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'message.get',
      params: { message: 'm1', waitMs: 20_000 },
    },
  ]);
});

test('it forwards an events session filter to the daemon', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ events: [], cursor: 'c', more: false }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_events_read',
    { session: 's1', waitMs: 1000 },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'events.read',
      params: { waitMs: 1000, session: 's1', limit: 50 },
    },
  ]);
});

test.each([
  ['with no turn key when the call gives none', { session: 's1' }, { session: 's1' }],
  ['with the turn the call gives', { session: 's1', turn: 3 }, { session: 's1', turn: 3 }],
])('it sends a session read %s', async (_case, args, params) => {
  const caller = buildStubFleetCaller({
    answer: () => ({
      session: buildMockSessionDescriptor({ id: toSessionID('s1') }),
      prompt: null,
      lastActivityAt: 1,
      pending: null,
      result: null,
      sessionRecord: null,
      turn: null,
    }),
  });

  await runTool(createTestFleetClient(caller), 'atc_session_get', args, {
    callerSessionID: null,
  });

  expect(caller.requests).toStrictEqual([{ method: 'session.get', params }]);
});

test('it refuses a session read of a given turn as feature_missing on a daemon too old for it, and sends nothing', async () => {
  const temporaryDirectory = createTempDir('atc-run-tool-legacy-');
  const socketPath = join(temporaryDirectory.path, 'daemon.sock');
  const older = startStubLegacyDaemon(socketPath, { replies: { 'session.get': { session: {} } } });

  const caller = createTransportCaller(socketPath, 'atc/test-build', (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  const read = runTool(
    createTestFleetClient(caller),
    'atc_session_get',
    { session: 's1', turn: 1 },
    { callerSessionID: null },
  );

  await expect(read).rejects.toMatchObject({ code: 'feature_missing' });

  expect(older.requests.map((request) => request.method)).toStrictEqual(['daemon.hello']);
});

test('it reads the whole text of each note of an events page by default', async () => {
  const answers: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    'events.read': {
      events: [
        { cursor: 'c1', at: 1, session: 's1', name: null, kind: 'note', detail: 'hi', label: 'l' },
        { cursor: 'c2', at: 2, session: 's1', name: null, kind: 'done', detail: null },
      ],
      cursor: 'c2',
      more: false,
    },
    'note.get': {
      note: 'n',
      at: 0,
      session: 's1',
      name: null,
      label: 'l',
      text: 'hi there',
      complete: true,
    },
  };

  const caller = buildStubFleetCaller({ answer: (request) => answers[request.method] ?? {} });

  const read = await runTool(
    createTestFleetClient(caller),
    'atc_events_read',
    { cursor: 'c0' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'events.read',
      params: { cursor: 'c0', limit: 50, waitMs: 0 },
    },
    { method: 'note.get', params: { note: 'c1' } },
  ]);

  expect(read.structured).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'note',
        detail: 'hi',
        label: 'l',
        text: 'hi there',
        complete: true,
      },
      { cursor: 'c2', at: 2, session: 's1', name: null, kind: 'done', detail: null },
    ],
    cursor: 'c2',
    more: false,
  });
});

test('it returns the note previews as the events carry them when the call asks for previews only', async () => {
  const answers: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    'events.read': {
      events: [
        { cursor: 'c1', at: 1, session: 's1', name: null, kind: 'note', detail: 'hi', label: 'l' },
        { cursor: 'c2', at: 2, session: 's1', name: null, kind: 'done', detail: null },
      ],
      cursor: 'c2',
      more: false,
    },
    'note.get': {
      note: 'n',
      at: 0,
      session: 's1',
      name: null,
      label: 'l',
      text: 'hi there',
      complete: true,
    },
  };

  const caller = buildStubFleetCaller({ answer: (request) => answers[request.method] ?? {} });

  const read = await runTool(
    createTestFleetClient(caller),
    'atc_events_read',
    { previewOnly: true },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    { method: 'events.read', params: { limit: 50, waitMs: 0 } },
  ]);

  expect(read.structured).toMatchObject({
    events: [
      { cursor: 'c1', kind: 'note', detail: 'hi', label: 'l' },
      { cursor: 'c2', kind: 'done' },
    ],
  });

  expect(read.structured?.['events']).not.toContainEqual(
    expect.objectContaining({ text: 'hi there' }),
  );
});

test.each([[{}], [{ previewOnly: true }]])(
  'it strips the note handle from every event when the call is %j',
  async (args) => {
    const caller = buildStubFleetCaller({
      answer: (request) =>
        request.method === 'events.read'
          ? {
              events: [
                {
                  cursor: 'c1',
                  at: 1,
                  session: 's1',
                  name: null,
                  kind: 'note',
                  detail: 'hi',
                  label: 'l',
                  note: 'handle-1',
                },
              ],
              cursor: 'c1',
              more: false,
            }
          : {
              note: 'n',
              at: 0,
              session: 's1',
              name: null,
              label: 'l',
              text: 'hi there',
              complete: true,
            },
    });

    const read = await runTool(createTestFleetClient(caller), 'atc_events_read', args, {
      callerSessionID: null,
    });

    expect(JSON.stringify(read.structured)).not.toInclude('handle-1');
    expect(read.text).not.toInclude('handle-1');
  },
);

test('it reads a note by the handle of its event before stripping it', async () => {
  const caller = buildStubFleetCaller({
    answer: (request) =>
      request.method === 'events.read'
        ? {
            events: [
              {
                cursor: 'c1',
                at: 1,
                session: 's1',
                name: null,
                kind: 'note',
                detail: 'hi',
                note: 'h1',
              },
            ],
            cursor: 'c1',
            more: false,
          }
        : {
            note: 'n',
            at: 0,
            session: 's1',
            name: null,
            label: 'l',
            text: 'hi there',
            complete: true,
          },
  });

  await runTool(createTestFleetClient(caller), 'atc_events_read', {}, { callerSessionID: null });

  expect(caller.requests.at(-1)).toStrictEqual({
    method: 'note.get',
    params: { note: 'h1' },
  });
});

test("it returns a message's whole answer on its answered event by default", async () => {
  const ctx = await setupTest();

  const id = await spawnNamedSession(
    (method, params) => ctx.daemon.client.sendRequest(method, params),
    'one',
    ctx.directory,
  );

  const answer = 'The importer skips empty rows. '.repeat(40);

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'does the importer skip empty rows?',
  });

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer },
  });

  const read = await waitFor(async () => {
    const tool = await runTool(
      createTestFleetClient(ctx.caller),
      'atc_events_read',
      {},
      { callerSessionID: null },
    );

    expect(JSON.stringify(tool.structured)).toInclude('message-answered');

    return tool;
  });

  expect(read.structured?.['events']).toPartiallyContain({
    kind: 'message-answered',
    message: sent['message'],
    detail: `${answer.slice(0, 599)}…`,
    text: answer,
    complete: true,
  });
});

test('it returns the answer preview on an answered event when the call asks for previews only', async () => {
  const ctx = await setupTest();

  const id = await spawnNamedSession(
    (method, params) => ctx.daemon.client.sendRequest(method, params),
    'one',
    ctx.directory,
  );

  const answer = 'The importer skips empty rows. '.repeat(40);

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'does the importer skip empty rows?',
  });

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer },
  });

  const read = await waitFor(async () => {
    const tool = await runTool(
      createTestFleetClient(ctx.caller),
      'atc_events_read',
      { previewOnly: true },
      { callerSessionID: null },
    );

    expect(JSON.stringify(tool.structured)).toInclude('message-answered');

    return tool;
  });

  const events = read.structured?.['events'];

  invariant(Array.isArray(events), 'no events');

  const answered: unknown = events.find(
    (feedEvent: unknown) => isRecord(feedEvent) && feedEvent['kind'] === 'message-answered',
  );

  expect(answered).toStrictEqual({
    cursor: expect.toBeString(),
    at: expect.toBeNumber(),
    session: id,
    name: 'one',
    kind: 'message-answered',
    message: sent['message'],
    detail: `${answer.slice(0, 599)}…`,
  });
});

test('it reads an answer by the handle of its event and strips the handle', async () => {
  const caller = buildStubFleetCaller({
    answer: (request) =>
      request.method === 'events.read'
        ? {
            events: [
              {
                cursor: 'c1',
                at: 1,
                session: 's1',
                name: null,
                kind: 'message-answered',
                message: 'm-1',
                detail: 'yes',
                answer: 'handle-1',
              },
            ],
            cursor: 'c1',
            more: false,
          }
        : {
            answer: 'handle-1',
            at: 0,
            session: 's1',
            name: null,
            message: 'm-1',
            text: 'yes, every row',
            complete: true,
          },
  });

  const read = await runTool(
    createTestFleetClient(caller),
    'atc_events_read',
    {},
    { callerSessionID: null },
  );

  expect(caller.requests.at(-1)).toStrictEqual({
    method: 'answer.get',
    params: { answer: 'handle-1' },
  });

  expect(read.structured).toStrictEqual({
    events: [
      {
        cursor: 'c1',
        at: 1,
        session: 's1',
        name: null,
        kind: 'message-answered',
        message: 'm-1',
        detail: 'yes',
        text: 'yes, every row',
        complete: true,
      },
    ],
    cursor: 'c1',
    more: false,
  });
});

test('it sends a message under the key the call gives', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ message: 'm1', status: 'queued' }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_message_send',
    { session: 's1', text: 'hello', idempotencyKey: 'k-1' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.message',
      params: { session: 's1', text: 'hello', idempotencyKey: 'k-1' },
    },
  ]);
});

test.each([
  ['an unkeyed send', {}],
  ['a keyed send', { idempotencyKey: 'k-1' }],
] as const)('it passes no from on to the daemon for %s that gives one', async (_case, keyed) => {
  const caller = buildStubFleetCaller({ answer: () => ({ message: 'm1', status: 'queued' }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_message_send',
    { session: 's1', text: 'hello', from: 'release-bot', ...keyed },
    { callerSessionID: null },
  );

  expect(caller.requests.map((request) => request.params)).toStrictEqual([
    { session: 's1', text: 'hello', idempotencyKey: expect.toBeString(), ...keyed },
  ]);
});

test('it spawns top-level under a key of its own when the calling session is gone', async () => {
  const ctx = await setupTest();

  const relay = buildStubFleetCaller({
    answer: (request) => ctx.caller.sendRequest(request.method, request.params, request.principal),
  });

  await runTool(
    createTestFleetClient(relay),
    'atc_session_spawn',
    { cwd: ctx.directory, idempotencyKey: 'k-1' },
    { callerSessionID: 'gone' },
  );

  expect(relay.requests).toStrictEqual([
    {
      method: 'session.spawn',
      params: {
        cwd: ctx.directory,
        name: '',
        prompt: '',
        idempotencyKey: 'k-1',
        cols: 100,
        rows: 30,
        parent: 'gone',
      },
    },
    {
      method: 'session.spawn',
      params: {
        cwd: ctx.directory,
        name: '',
        prompt: '',
        idempotencyKey:
          'top-level:7c35c5a1785d20704e44d5de4beb81c1fce91b6fe48ed7c3159af6f7f832078b',
        cols: 100,
        rows: 30,
      },
    },
  ]);
});

test('it derives a top-level fallback key within the daemon cap from the longest key a call may pass', async () => {
  const ctx = await setupTest();

  const relay = buildStubFleetCaller({
    answer: (request) => ctx.caller.sendRequest(request.method, request.params, request.principal),
  });

  await runTool(
    createTestFleetClient(relay),
    'atc_session_spawn',
    { cwd: ctx.directory, idempotencyKey: 'k'.repeat(180) },
    { callerSessionID: 'gone' },
  );

  expect(relay.requests.map((request) => request.params?.['idempotencyKey'])).toStrictEqual([
    'k'.repeat(180),
    expect.stringMatching(/^top-level:[0-9a-f]{64}$/u),
  ]);
});

test('it derives the same top-level fallback key when the call is retried', async () => {
  const ctx = await setupTest();

  const relay = buildStubFleetCaller({
    answer: (request) => ctx.caller.sendRequest(request.method, request.params, request.principal),
  });

  await runTool(
    createTestFleetClient(relay),
    'atc_session_spawn',
    { cwd: ctx.directory, idempotencyKey: 'k'.repeat(180) },
    { callerSessionID: 'gone' },
  );

  await runTool(
    createTestFleetClient(relay),
    'atc_session_spawn',
    { cwd: ctx.directory, idempotencyKey: 'k'.repeat(180) },
    { callerSessionID: 'gone' },
  );

  const keys = relay.requests.map((request) => request.params?.['idempotencyKey']);

  expect(keys).toStrictEqual([
    'k'.repeat(180),
    expect.stringMatching(/^top-level:[0-9a-f]{64}$/u),
    'k'.repeat(180),
    keys[1],
  ]);
});

test('it refuses a spawn key longer than 180 characters as bad_args and sends nothing', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({ session: buildMockSessionDescriptor({ id: toSessionID('s-1') }) }),
  });

  const call = runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/tmp', idempotencyKey: 'k'.repeat(181) },
    { callerSessionID: null },
  );

  await expect(call).rejects.toMatchObject({ code: 'bad_args' });

  expect(caller.requests).toStrictEqual([]);
});

test('it refuses a message key longer than 180 characters as bad_args and sends nothing', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ message: 'm1', status: 'queued' }) });

  const call = runTool(
    createTestFleetClient(caller),
    'atc_message_send',
    { session: 's1', text: 'hello', idempotencyKey: 'k'.repeat(181) },
    { callerSessionID: null },
  );

  await expect(call).rejects.toMatchObject({ code: 'bad_args' });

  expect(caller.requests).toStrictEqual([]);
});

test('it spawns on the target the call gives', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({ session: buildMockSessionDescriptor({ id: toSessionID('s-1') }) }),
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/tmp', target: 'box' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.spawn',
      params: {
        cwd: '/tmp',
        name: '',
        prompt: '',
        target: 'box',
        idempotencyKey: expect.toBeString(),
        cols: 100,
        rows: 30,
      },
    },
  ]);
});

test('it spawns with the workspace the call gives', async () => {
  const workspace = { kind: 'git', url: 'https://example.com/r.git', ref: 'main' };

  const caller = buildStubFleetCaller({
    answer: () => ({ session: buildMockSessionDescriptor({ id: toSessionID('s-1') }) }),
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/tmp/ws', workspace },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.spawn',
      params: {
        cwd: '/tmp/ws',
        name: '',
        prompt: '',
        workspace,
        idempotencyKey: expect.toBeString(),
        cols: 100,
        rows: 30,
      },
    },
  ]);
});

test('it spawns a git workspace without a cwd and returns the directory the daemon picked under the home', async () => {
  const ctx = await setupTest();
  const git = await createGitFixture({ prefix: 'atc-run-tool-git-' });

  const home = join(ctx.directory, 'home');

  const result = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_spawn',
    { workspace: { kind: 'git', url: git.upstream, ref: 'main' } },
    { callerSessionID: null },
  );

  expect(result.structured).toMatchObject({
    cwd: join(home, '.local/share/atc/workspaces/upstream-main'),
    workspace: { repoURL: git.upstream, ref: 'main' },
  });

  expect(existsSync(join(home, '.local/share/atc/workspaces/upstream-main', '.git'))).toBeTrue();
});

test('it returns the warnings a workspace spawn left with the session', async () => {
  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-1') });

  const caller = buildStubFleetCaller({
    answer: () => ({ session: descriptor, warnings: ['changes stay behind'] }),
  });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/tmp/ws', workspace: { kind: 'path', path: '/src/repo', allowDirty: 'warn' } },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({ ...descriptor, warnings: ['changes stay behind'] });
});

test('it returns a terminal spawn as the session alone when the daemon answers its turn', async () => {
  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-1') });
  const caller = buildStubFleetCaller({ answer: () => ({ session: descriptor, turn: 1 }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/work', prompt: 'hello' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual(descriptor);
});

test('it spawns a headless session as turn 1 and hands the agent its prompt and outputSchema', async () => {
  const ctx = await setupTest();

  const spawned = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_spawn',
    {
      cwd: ctx.directory,
      prompt: 'What is two plus two?',
      mode: 'headless',
      outputSchema: {
        type: 'object',
        properties: { answer: { type: 'number' } },
        required: ['answer'],
      },
    },
    { callerSessionID: null },
  );

  const run = await ctx.headless.waitForTurn(0);

  expect({
    turn: spawned.structured?.['turn'],
    request: { prompt: run.request.prompt, outputSchema: run.request.outputSchema },
  }).toStrictEqual({
    turn: 1,
    request: {
      prompt: 'What is two plus two?',
      outputSchema: {
        type: 'object',
        properties: { answer: { type: 'number' } },
        required: ['answer'],
      },
    },
  });
});

test("it returns the structured output of a headless session's ended first turn from atc_session_get", async () => {
  const ctx = await setupTest();

  const client = createTestFleetClient(ctx.caller);

  const spawned = await runTool(
    client,
    'atc_session_spawn',
    {
      cwd: ctx.directory,
      prompt: 'What is two plus two?',
      mode: 'headless',
      outputSchema: {
        type: 'object',
        properties: { answer: { type: 'number' } },
        required: ['answer'],
      },
    },
    { callerSessionID: null },
  );

  const run = await ctx.headless.waitForTurn(0);

  run.writeReading({
    kind: 'end',
    end: { kind: 'result', result: '4', output: { answer: 4 }, usage: buildMockTurnUsage() },
  });

  run.exit(0);

  const session = spawned.structured?.['id'];

  const got = await waitFor(async () => {
    const read = await runTool(client, 'atc_session_get', { session }, { callerSessionID: null });

    expect(read.structured).toMatchObject({ turn: { state: 'ended' } });

    return read;
  });

  expect(got.structured?.['turn']).toStrictEqual({
    number: 1,
    state: 'ended',
    end: expect.objectContaining({ kind: 'result', output: { answer: 4 } }),
  });
});

test('it returns the daemon refusal of an outputSchema without headless mode as bad_args', async () => {
  const ctx = await setupTest();

  const call = runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_spawn',
    {
      cwd: ctx.directory,
      prompt: 'What is two plus two?',
      outputSchema: { type: 'object', properties: { answer: { type: 'number' } } },
    },
    { callerSessionID: null },
  );

  await expect(call).rejects.toMatchObject({ code: 'bad_args' });
});

test('it returns the daemon refusal of tools for an agent with no tool inventory', async () => {
  const ctx = await setupTest();

  const call = runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_spawn',
    {
      cwd: ctx.directory,
      prompt: 'What is two plus two?',
      mode: 'headless',
      tools: ['Read', 'Grep'],
      skills: ['~/skills/review'],
      permissionMode: 'dontAsk',
    },
    { callerSessionID: null },
  );

  await expect(call).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'no_tool_inventory' },
  });
});

test('it answers a spawn under a minted key with the fields of a spawn under no key', async () => {
  const ctx = await setupTest();

  const unkeyed = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 100,
    rows: 30,
  });

  const result = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_spawn',
    { cwd: ctx.directory },
    { callerSessionID: null },
  );

  expect(Object.keys(result.structured ?? {}).toSorted()).toStrictEqual(
    Object.keys(getRecord(unkeyed, 'session')).toSorted(),
  );
});

test('it answers a message under a minted key with the fields of a message under no key', async () => {
  const ctx = await setupTest();

  const session = await spawnNamedSession(
    (method, params) => ctx.daemon.client.sendRequest(method, params),
    'one',
    ctx.directory,
  );

  const unkeyed = await ctx.caller.sendRequest('session.message', { session, text: 'first' });

  const result = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_message_send',
    { session, text: 'second' },
    { callerSessionID: null },
  );

  expect(Object.keys(result.structured ?? {}).toSorted()).toStrictEqual(
    Object.keys(unkeyed).toSorted(),
  );
});

test('it submits a session input line', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  await runTool(
    createTestFleetClient(caller),
    'atc_terminal_type',
    { session: 's1', text: 'hello' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    { method: 'session.submit', params: { session: 's1', text: 'hello' } },
  ]);
});

test('it answers a typed line with the written flag', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_terminal_type',
    { session: 's1', text: 'hello' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({ written: true });
  expect(JSON.parse(result.text)).toStrictEqual({ written: true });
});

test('it answers a typed line with the number of the turn the daemon gave it', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ turn: 3 }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_terminal_type',
    { session: 's1', text: 'hello' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({ written: true, turn: 3 });
});

test('it reads the menu of a session when a choice call holds no menu token', async () => {
  const menu = {
    text: 'Do you want to proceed?',
    options: [
      { option: 1, label: 'Yes', checked: null, highlighted: true },
      { option: 2, label: 'No', checked: null, highlighted: false },
    ],
    menuToken: 'menu-of-the-test',
  };

  const caller = buildStubFleetCaller({ answer: () => ({ menu }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_terminal_choose',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({ menu });
  expect(caller.requests).toStrictEqual([{ method: 'session.menu', params: { session: 's1' } }]);
});

test('it sends a choice with its option, label and menu token', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ pressed: 'enter', menu: null }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_terminal_choose',
    { session: 's1', menuToken: 'menu-of-the-test', option: 2, label: 'No' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({ pressed: 'enter', menu: null });

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.choose',
      params: { session: 's1', menuToken: 'menu-of-the-test', option: 2, label: 'No' },
    },
  ]);
});

test('it returns the partial flag of a choice whose menu the daemon could not read whole', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({
      pressed: 'enter',
      menu: {
        text: 'Pick a lamp for the porch',
        options: [{ option: 1, label: 'amber-lamp', checked: null, highlighted: true }],
        menuToken: 'menu-of-the-test',
      },
      partial: true,
    }),
  });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_terminal_choose',
    { session: 's1', menuToken: 'menu-before-the-choice', option: 1, label: 'Yes' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({
    pressed: 'enter',
    menu: {
      text: 'Pick a lamp for the porch',
      options: [{ option: 1, label: 'amber-lamp', checked: null, highlighted: true }],
      menuToken: 'menu-of-the-test',
    },
    partial: true,
  });
});

test('it sends Escape on a menu with its menu token', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ pressed: 'escape', menu: null }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_terminal_choose',
    { session: 's1', menuToken: 'menu-of-the-test', key: 'escape' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.choose',
      params: { session: 's1', menuToken: 'menu-of-the-test', key: 'escape' },
    },
  ]);
});

test('it refuses a choice without a menu token and sends nothing', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ pressed: 'enter', menu: null }) });

  const chosen = runTool(
    createTestFleetClient(caller),
    'atc_terminal_choose',
    { session: 's1', option: 1, label: 'Yes' },
    { callerSessionID: null },
  );

  await expect(chosen).rejects.toMatchObject({ code: 'bad_args' });

  expect(caller.requests).toStrictEqual([]);
});

test('it stops a session without ever removing it', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ stopped: true }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_stop',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.kill',
      params: { session: 's1', stopOnly: true },
    },
  ]);

  expect(result.structured).toStrictEqual({ stopped: true });
});

test('it reports a session that had already exited as not stopped', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ stopped: false }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_stop',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({ stopped: false });
});

test('it detaches a session through an update with a null parent', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_update',
    { session: 's1', parent: null },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.update',
      params: { session: 's1', parent: null },
    },
  ]);
});

test('it renames a session through an update', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_update',
    { session: 's1', name: 'from-mcp' },
    { callerSessionID: null },
  );

  expect(result).toStrictEqual({ text: 'updated', structured: null });

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.update',
      params: { session: 's1', name: 'from-mcp' },
    },
  ]);
});

test('it reports a rename the daemon skipped because the agent named the session', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ renameSkipped: 'agent_named' }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_update',
    { session: 's1', name: 'from-mcp' },
    { callerSessionID: null },
  );

  expect(result).toStrictEqual({
    text: 'updated, not renamed: the agent named this session itself with /rename, and a name the agent sets wins over one set here. Any pin or detach in the call applied.',
    structured: null,
  });
});

test('it answers a mark-read with the text marked read', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_mark_read',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(result).toStrictEqual({ text: 'marked read', structured: null });
});

test.each(['atc_report_get', 'atc_resume_command', 'atc_session_kill'])(
  'it no longer runs %s',
  async (name) => {
    const caller = buildStubFleetCaller();

    await expect(
      runTool(createTestFleetClient(caller), name, {}, { callerSessionID: null }),
    ).rejects.toThrow(`unknown tool '${name}'`);
  },
);

test('it forwards an explicit clone trust decision', async () => {
  const workspace = { kind: 'git', url: 'https://example.com/r.git', ref: 'main' };

  const caller = buildStubFleetCaller({
    answer: () => ({ session: buildMockSessionDescriptor({ id: toSessionID('s-1') }) }),
  });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_spawn',
    { cwd: '/tmp/ws', workspace, trustClonedWorkspace: true },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.spawn',
      params: {
        cwd: '/tmp/ws',
        name: '',
        prompt: '',
        workspace,
        trustClonedWorkspace: true,
        idempotencyKey: expect.toBeString(),
        cols: 100,
        rows: 30,
      },
    },
  ]);
});

test('it forwards a session adopt with the terminal size the router sets', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_adopt',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    { method: 'session.adopt', params: { session: 's1', cols: 100, rows: 30 } },
  ]);

  expect(result.structured).toStrictEqual({ adopted: true });
});

test('it forwards a session eject with its prompt and returns the handoff turn', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ turn: 4 }) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_eject',
    { session: 's1', prompt: 'Finish the migration.' },
    { callerSessionID: null },
  );

  expect({ requests: caller.requests, structured: result.structured }).toStrictEqual({
    requests: [
      { method: 'session.eject', params: { session: 's1', prompt: 'Finish the migration.' } },
    ],
    structured: { ejected: true, turn: 4 },
  });
});

test('it forwards a session eject with no prompt, so the daemon sends its default instruction', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ turn: 2 }) });

  await runTool(
    createTestFleetClient(caller),
    'atc_session_eject',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([{ method: 'session.eject', params: { session: 's1' } }]);
});

test('it returns an eject without a turn when an older daemon answers with an empty reply', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_eject',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({ ejected: true });
});

test('it refuses a session eject with an empty prompt and sends nothing', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ turn: 2 }) });

  const ejected = runTool(
    createTestFleetClient(caller),
    'atc_session_eject',
    { session: 's1', prompt: '' },
    { callerSessionID: null },
  );

  await expect(ejected).rejects.toMatchObject({ code: 'bad_args' });

  expect(caller.requests).toStrictEqual([]);
});

test('it forwards an auth rebind and returns the new revision with the sessions pending a restart', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({ revision: 2, restartPending: ['s1'] }),
  });

  const result = await runTool(
    createTestFleetClient(caller),
    'atc_session_auth_rebind',
    { session: 's1' },
    { callerSessionID: null },
  );

  expect(caller.requests).toStrictEqual([
    { method: 'session.auth.rebind', params: { session: 's1' } },
  ]);

  expect(result.structured).toStrictEqual({ revision: 2, restartPending: ['s1'] });
});

test('it refuses an auth rebind from a remote client acting as a principal and sends nothing', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({ revision: 2, restartPending: [] }) });

  const rebound = runTool(
    createTestFleetClient(caller, { id: 'ops', name: 'ops-console' }),
    'atc_session_auth_rebind',
    { session: 's1' },
    { callerSessionID: null },
  );

  await expect(rebound).rejects.toMatchObject({ code: 'unauthorized' });

  expect(caller.requests).toStrictEqual([]);
});

test('it starts a stopped local session again with its agent session resumed', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'local',
    resume: 'agent-session-1',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_stop',
    { session: id },
    { callerSessionID: null },
  );

  ctx.planSpawn.mockClear();

  const adopted = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_adopt',
    { session: id },
    { callerSessionID: null },
  );

  expect(adopted.structured).toStrictEqual({ adopted: true });

  expect(ctx.planSpawn.mock.calls.map(([opts]) => opts.resume)).toStrictEqual([
    toAgentSessionID('agent-session-1'),
  ]);

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, alive: true, mode: 'pty' }],
  });
});

test('it wakes the host of a session that a stop put to sleep and starts the session on it', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'box',
    resume: 'agent-session-1',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_stop',
    { session: id },
    { callerSessionID: null },
  );

  const slept = await ctx.caller.sendRequest('session.list');

  const adopted = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_adopt',
    { session: id },
    { callerSessionID: null },
  );

  expect(slept).toMatchObject({ sessions: [{ id, alive: false, lifecycle: { vm: 'asleep' } }] });
  expect(adopted.structured).toStrictEqual({ adopted: true });

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, alive: true, lifecycle: { vm: 'awake', harness: 'running' } }],
  });
});

test('it refuses a remote client a stopped session on a target outside its reach and starts nothing', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'local',
    resume: 'agent-session-1',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_stop',
    { session: id },
    { callerSessionID: null },
  );

  ctx.planSpawn.mockClear();

  const remote = createTestFleetClient(ctx.caller, { id: 'ops', name: 'ops-console' });
  const refused = runTool(remote, 'atc_session_adopt', { session: id }, { callerSessionID: null });

  await expect(refused).rejects.toMatchObject({ code: 'no_such_session' });

  expect(ctx.planSpawn.mock.calls).toStrictEqual([]);

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, alive: false }],
  });
});

test('it lets a remote client wake a stopped session on a target in its reach', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'box',
    resume: 'agent-session-1',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_stop',
    { session: id },
    { callerSessionID: null },
  );

  const remote = createTestFleetClient(ctx.caller, { id: 'ops', name: 'ops-console' });

  const adopted = await runTool(
    remote,
    'atc_session_adopt',
    { session: id },
    { callerSessionID: null },
  );

  expect(adopted.structured).toStrictEqual({ adopted: true });

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, alive: true }],
  });
});

test('it starts a stopped pinned session again, since a pin guards only against a forget', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'local',
    resume: 'agent-session-1',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await ctx.caller.sendRequest('session.update', { session: id, pinned: true });

  await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_stop',
    { session: id },
    { callerSessionID: null },
  );

  const adopted = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_adopt',
    { session: id },
    { callerSessionID: null },
  );

  expect(adopted.structured).toStrictEqual({ adopted: true });

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, alive: true, pinned: true }],
  });
});

test('it hands out a token and changes nothing for a live session on a host-destroying target', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'hosted',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const offered = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id, stop: true },
    { callerSessionID: null },
  );

  expect(offered.structured).toStrictEqual({
    confirmToken: expect.toBeString(),
    expiresAt: expect.toBeNumber(),
  });

  expect(ctx.stubProvider.destroyed).toBeEmpty();

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, alive: true })],
  });
});

test('it destroys the host and drops the live session when the second call carries the token', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'hosted',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const offered = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id, stop: true },
    { callerSessionID: null },
  );

  const forgotten = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id, stop: true, confirmToken: offered.structured?.['confirmToken'] },
    { callerSessionID: null },
  );

  expect(forgotten.structured).toStrictEqual({
    forgotten: true,
    destroyed: true,
    workspace: { outcome: 'none' },
  });

  expect<readonly unknown[]>(ctx.stubProvider.destroyed).toStrictEqual([id]);

  await expect(
    runTool(createTestFleetClient(ctx.caller), 'atc_sessions_list', {}, { callerSessionID: null }),
  ).resolves.toStrictEqual({ text: expect.toBeString(), structured: { sessions: [] } });
});

test('it hands out a token for a dead session on a host-destroying target and changes nothing', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'hosted',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await ctx.caller.sendRequest('session.kill', { session: id });

  const offered = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id },
    { callerSessionID: null },
  );

  expect(offered.structured).toStrictEqual({
    confirmToken: expect.toBeString(),
    expiresAt: expect.toBeNumber(),
  });

  expect(ctx.stubProvider.destroyed).toBeEmpty();

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, alive: false })],
  });
});

test('it forgets a dead session on a local target in one call', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await ctx.caller.sendRequest('session.kill', { session: id });

  const forgotten = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id },
    { callerSessionID: null },
  );

  expect(forgotten.structured).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  await expect(
    runTool(createTestFleetClient(ctx.caller), 'atc_sessions_list', {}, { callerSessionID: null }),
  ).resolves.toStrictEqual({ text: expect.toBeString(), structured: { sessions: [] } });
});

test('it stops and forgets a live session on a local target in one call when stop is true', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const forgotten = await runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id, stop: true },
    { callerSessionID: null },
  );

  expect(forgotten.structured).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  await expect(
    runTool(createTestFleetClient(ctx.caller), 'atc_sessions_list', {}, { callerSessionID: null }),
  ).resolves.toStrictEqual({ text: expect.toBeString(), structured: { sessions: [] } });
});

test('it refuses a live session without stop and leaves it running', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'hosted',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const refused = runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id },
    { callerSessionID: null },
  );

  await expect(refused).rejects.toThrowWithMessage(Error, /^session_live: .*stop: true/u);

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, alive: true })],
  });
});

test('it refuses a pinned session and leaves it listed', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await ctx.caller.sendRequest('session.update', { session: id, pinned: true });

  const refused = runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: id, stop: true },
    { callerSessionID: null },
  );

  await expect(refused).rejects.toThrowWithMessage(Error, /^session_pinned: .*atc_session_update/u);

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, pinned: true, alive: true })],
  });
});

test('it refuses a sub-session of a pinned session and leaves both listed', async () => {
  const ctx = await setupTest();

  const spawnedParent = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const parent = getRecord(spawnedParent, 'session')['id'];

  const spawnedChild = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  await ctx.caller.sendRequest('session.update', { session: parent, pinned: true });

  const refused = runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: child, stop: true },
    { callerSessionID: null },
  );

  await expect(refused).rejects.toThrowWithMessage(Error, /^session_pinned: /u);

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id: parent }), expect.objectContaining({ id: child })],
  });
});

test('it refuses a session a pin reaches just before the forget does', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const pinning = buildStubFleetCaller({
    answer: async (request) => {
      await ctx.caller.sendRequest('session.update', { session: id, pinned: true });

      return ctx.caller.sendRequest(request.method, request.params, request.principal);
    },
  });

  const refused = runTool(
    createTestFleetClient(pinning),
    'atc_session_forget',
    { session: id, stop: true },
    { callerSessionID: null },
  );

  await expect(refused).rejects.toThrowWithMessage(Error, /^session_pinned: .*atc_session_update/u);

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, pinned: true, alive: true })],
  });
});

test('it refuses an unknown session as no_such_session before any token exists', async () => {
  const ctx = await setupTest();

  const refused = runTool(
    createTestFleetClient(ctx.caller),
    'atc_session_forget',
    { session: 'nope', stop: true },
    { callerSessionID: null },
  );

  await expect(refused).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it refuses a principal a session on a target it cannot use as no_such_session and keeps the session', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.caller.sendRequest('session.spawn', {
    cwd: ctx.directory,
    target: 'hosted',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const refused = runTool(
    createTestFleetClient(ctx.caller, { id: 'outsider', name: 'Lantern Notes' }),
    'atc_session_forget',
    { session: id, stop: true },
    { callerSessionID: null },
  );

  await expect(refused).rejects.toMatchObject({ code: 'no_such_session' });

  await expect(ctx.caller.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, alive: true })],
  });

  expect(ctx.stubProvider.destroyed).toBeEmpty();
});

test('it answers the daemons tool without the gateway build, the contract and the features of each daemon', async () => {
  const caller = buildStubFleetCaller({
    features: ['fleet.daemons'],
    answer: () => ({
      daemons: [
        {
          name: 'build-box',
          state: 'up',
          build: 'atc 7.25.1',
          daemonID: 'd-build-box',
          features: ['session.host'],
        },
      ],
      defaultDaemon: 'build-box',
      build: 'atc-gateway 1.9.0',
      contract: '7.26.0',
    }),
  });

  const result = await runTool(
    createTestFleetClient(caller, { id: 'service:ci', name: 'ci' }),
    'atc_daemons_list',
    {},
    { callerSessionID: null },
  );

  expect(result.structured).toStrictEqual({
    daemons: [{ name: 'build-box', state: 'up', build: 'atc 7.25.1', daemonID: 'd-build-box' }],
    defaultDaemon: 'build-box',
  });
});
