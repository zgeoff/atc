import { expect, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import { isRecord } from '@atc/core';
import { ignoreRejection } from '@zgeoff/std';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createAppServerConnection } from '../app-server/create-app-server-connection';
import { startStubCodexAppServer } from './start-stub-codex-app-server';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-stub-app-server-');
  const socket = join(temporaryDirectory.path, 'codex.sock');

  return { socket };
}

test('it completes a turn with the final reply after the message it carries', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { reply: 'all done' });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 1 });
  });

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: {
        threadId: 'thread-1',
        input: [{ type: 'text', text: 'check the build' }],
        clientUserMessageId: 'm-1',
      },
    }),
  );

  await waitFor(() => {
    expect(received).toPartiallyContain({ method: 'turn/completed' });
  });

  expect(received).toPartiallyContain({
    method: 'turn/completed',
    params: {
      threadId: 'thread-1',
      turn: {
        id: 'turn-2',
        status: 'completed',
        items: [
          { type: 'userMessage', id: 'item-3', text: 'check the build', clientId: 'm-1' },
          { type: 'agentMessage', id: 'item-4', text: 'all done', phase: 'final_answer' },
        ],
      },
    },
  });
});

test('it adds a second message to the turn in progress', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { holdTurns: true });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  for (const [id, text] of [
    [2, 'one'],
    [3, 'two'],
  ] as const) {
    ws.send(
      JSON.stringify({
        id,
        method: 'turn/start',
        params: { threadId: 'thread-1', input: [{ type: 'text', text }] },
      }),
    );
  }

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 3 });
  });

  expect(received).toIncludeAllPartialMembers([
    { id: 2, result: { turn: { id: 'turn-2', status: 'inProgress', items: [] } } },
    { id: 3, result: { turn: { id: 'turn-2', status: 'inProgress', items: [] } } },
  ]);
});

test('it completes a held turn before it answers a resume, when the scenario asks', async () => {
  const ctx = setupTest();

  const server = startStubCodexAppServer(ctx.socket, {
    holdTurns: true,
    completeHeldTurnsOnResume: true,
  });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'one' }] },
    }),
  );

  ws.send(JSON.stringify({ id: 3, method: 'thread/resume', params: { threadId: 'thread-1' } }));

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 3 });
  });

  const completedAt = received.findIndex(
    (message) => isRecord(message) && message['method'] === 'turn/completed',
  );

  const resumedAt = received.findIndex((message) => isRecord(message) && message['id'] === 3);

  expect(completedAt).toBeWithin(0, resumedAt);
});

test('it fails every history read from the connection the scenario names', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { failTurnsListFrom: 1 });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));
  ws.send(JSON.stringify({ id: 2, method: 'thread/turns/list', params: { threadId: 'thread-1' } }));

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 2 });
  });

  expect(received).toPartiallyContain({
    id: 2,
    error: { code: -32_603, message: 'failed to read thread history' },
  });
});

test('it lists turns newest first, a page at a time', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, {});

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  for (const id of [2, 3]) {
    ws.send(
      JSON.stringify({
        id,
        method: 'turn/start',
        params: { threadId: 'thread-1', input: [{ type: 'text', text: `turn ${id}` }] },
      }),
    );
  }

  ws.send(
    JSON.stringify({
      id: 4,
      method: 'thread/turns/list',
      params: { threadId: 'thread-1', limit: 1, cursor: '1' },
    }),
  );

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 4 });
  });

  expect(received).toPartiallyContain({
    id: 4,
    result: { data: [expect.objectContaining({ id: 'turn-2' })], nextCursor: null },
  });
});

test('it refuses a request for a thread it does not hold', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, {});

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/resume', params: { threadId: 'missing' } }));

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 1 });
  });

  expect(received).toPartiallyContain({
    id: 1,
    error: { code: -32_600, message: 'thread not loaded' },
  });
});

test('it closes the connection in place of the answer to the turn start the scenario names', async () => {
  const ctx = setupTest();

  const server = startStubCodexAppServer(ctx.socket, {
    holdTurns: true,
    dropOnTurnStart: 1,
  });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const closed = new Promise((resolve) => {
    ws.addEventListener('close', resolve, { once: true });
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'one' }] },
    }),
  );

  await expect(closed).toResolve();
});

test('it takes the turn start the scenario names but sends the dropped connection no notification of it', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { holdTurns: true, dropOnTurnStart: 1 });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  const closed = new Promise((resolve) => {
    ws.addEventListener('close', resolve, { once: true });
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: {
        threadId: 'thread-1',
        input: [{ type: 'text', text: 'one' }],
        clientUserMessageId: 'm-1',
      },
    }),
  );

  await closed;

  const reader = new WebSocket(`ws+unix://${ctx.socket}`);

  const read: unknown[] = [];

  onTestFinished(() => {
    reader.close();
  });

  reader.addEventListener('message', (messageEvent) => {
    read.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    reader.addEventListener('open', resolve, { once: true });
  });

  reader.send(
    JSON.stringify({ id: 3, method: 'thread/turns/list', params: { threadId: 'thread-1' } }),
  );

  await waitFor(() => {
    expect(read).toPartiallyContain({ id: 3 });
  });

  expect(received).toStrictEqual([
    { method: 'thread/started', params: { thread: { id: 'thread-1' } } },
    { id: 1, result: { thread: { id: 'thread-1', status: { type: 'idle' } } } },
  ]);

  expect(read).toPartiallyContain({
    id: 3,
    result: {
      data: [
        {
          id: 'turn-2',
          status: 'inProgress',
          items: [{ type: 'userMessage', id: 'item-3', text: 'one', clientId: 'm-1' }],
        },
      ],
      nextCursor: null,
    },
  });
});

test('it closes the connection before it takes the turn start the scenario names', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { holdTurns: true, dropBeforeTurnStart: 1 });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const closed = new Promise((resolve) => {
    ws.addEventListener('close', resolve, { once: true });
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'one' }] },
    }),
  );

  await closed;

  const reader = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    reader.close();
  });

  reader.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    reader.addEventListener('open', resolve, { once: true });
  });

  reader.send(
    JSON.stringify({ id: 3, method: 'thread/turns/list', params: { threadId: 'thread-1' } }),
  );

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 3 });
  });

  expect(received).toPartiallyContain({ id: 3, result: { data: [], nextCursor: null } });
});

test('it refuses a history read of a thread the scenario names', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { refuseTurnsListOf: ['thread-1'] });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));
  ws.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }));
  ws.send(JSON.stringify({ id: 3, method: 'thread/turns/list', params: { threadId: 'thread-1' } }));
  ws.send(JSON.stringify({ id: 4, method: 'thread/turns/list', params: { threadId: 'thread-2' } }));

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 4 });
  });

  expect(received).toPartiallyContain({
    id: 3,
    error: { code: -32_600, message: 'no rollout found for thread id thread-1' },
  });

  expect(received).toPartiallyContain({ id: 4, result: { data: [], nextCursor: null } });
});

test('it records each request and hands it to the listener', async () => {
  const ctx = setupTest();
  const seen: unknown[] = [];

  const server = startStubCodexAppServer(ctx.socket, {}, (request) => {
    seen.push(request);
  });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  onTestFinished(() => {
    ws.close();
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: {} } }));

  await waitFor(() => {
    expect(server.requests).toHaveLength(1);
  });

  expect(server.requests).toStrictEqual([{ method: 'initialize', params: { clientInfo: {} } }]);
  expect(seen).toStrictEqual([{ method: 'initialize', params: { clientInfo: {} } }]);
});

test('it resolves a tool call with the result the client answers', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { holdTurns: true });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    const message: unknown = JSON.parse(String(messageEvent.data));

    received.push(message);

    if (isRecord(message) && message['method'] === 'item/tool/call') {
      ws.send(JSON.stringify({ id: message['id'], result: { success: true, contentItems: [] } }));
    }
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'one' }] },
    }),
  );

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 2 });
  });

  const result = await server.callTool('note', { text: 'halfway' });

  expect(result).toStrictEqual({ success: true, contentItems: [] });

  expect(received).toPartiallyContain({
    method: 'item/tool/call',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-2',
      callId: 'call-4',
      namespace: 'atc',
      tool: 'note',
      arguments: { text: 'halfway' },
    },
  });
});

test('it answers history reads on a connection before the one the scenario names', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { failTurnsListFrom: 2 });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));
  ws.send(JSON.stringify({ id: 2, method: 'thread/turns/list', params: { threadId: 'thread-1' } }));

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 2 });
  });

  expect(received).toPartiallyContain({ id: 2, result: { data: [], nextCursor: null } });
});

test('it refuses every turn start when the scenario asks', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { rejectTurnStarts: true });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'one' }] },
    }),
  );

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 2 });
  });

  expect(received).toPartiallyContain({
    id: 2,
    error: { code: -32_602, message: 'input rejected' },
  });

  expect(received).not.toPartiallyContain({ method: 'turn/started' });
});

test('it answers the first turn starts the scenario names as overloaded and takes the next', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { overloadTurnStarts: 1 });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'one' }] },
    }),
  );

  ws.send(
    JSON.stringify({
      id: 3,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'two' }] },
    }),
  );

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 3 });
  });

  expect(received).toPartiallyContain({
    id: 2,
    error: { code: -32_001, message: 'Server overloaded; retry later.' },
  });

  expect(received).toPartiallyContain({
    id: 3,
    result: { turn: { id: 'turn-2', status: 'completed', items: [] } },
  });
});

test('it completes every held turn when the test asks', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { holdTurns: true, reply: 'done' });

  onTestFinished(() => server.stop());

  const ws = new WebSocket(`ws+unix://${ctx.socket}`);

  const received: unknown[] = [];

  onTestFinished(() => {
    ws.close();
  });

  ws.addEventListener('message', (messageEvent) => {
    received.push(JSON.parse(String(messageEvent.data)));
  });

  await new Promise((resolve) => {
    ws.addEventListener('open', resolve, { once: true });
  });

  ws.send(JSON.stringify({ id: 1, method: 'thread/start', params: {} }));

  ws.send(
    JSON.stringify({
      id: 2,
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'one' }] },
    }),
  );

  await waitFor(() => {
    expect(received).toPartiallyContain({ id: 2 });
  });

  expect(received).not.toPartiallyContain({ method: 'turn/completed' });

  server.completeHeldTurns();

  await waitFor(() => {
    expect(received).toPartiallyContain({ method: 'turn/completed' });
  });
});

test.each([
  { ephemeral: true, startParams: { ephemeral: true } },
  { ephemeral: false, startParams: {} },
])('it reads a thread as ephemeral $ephemeral', async (row) => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, {});

  onTestFinished(() => server.stop());

  const conn = await createAppServerConnection(`ws+unix://${ctx.socket}`);

  onTestFinished(() => {
    conn.dispose();
  });

  await conn.sendRequest('thread/start', row.startParams);

  const read = await conn.sendRequest('thread/read', { threadId: 'thread-1' });

  expect(read).toStrictEqual({ thread: { id: 'thread-1', ephemeral: row.ephemeral } });
});

test('it answers no thread read when the scenario holds them', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, { holdThreadReads: true });

  onTestFinished(() => server.stop());

  const conn = await createAppServerConnection(`ws+unix://${ctx.socket}`);

  onTestFinished(() => {
    conn.dispose();
  });

  await conn.sendRequest('thread/start', {});

  let answered = false;

  const readThread = async () => {
    try {
      await conn.sendRequest('thread/read', { threadId: 'thread-1' });

      answered = true;
    } catch {}
  };

  ignoreRejection(readThread(), 'readThread drops a read that the end of the test cuts off');

  await conn.sendRequest('thread/inject_items', { threadId: 'thread-1', items: [] });

  expect(answered).toBeFalse();
});

test('it refuses to resume an ephemeral thread, which has no rollout', async () => {
  const ctx = setupTest();
  const server = startStubCodexAppServer(ctx.socket, {});

  onTestFinished(() => server.stop());

  const conn = await createAppServerConnection(`ws+unix://${ctx.socket}`);

  onTestFinished(() => {
    conn.dispose();
  });

  await conn.sendRequest('thread/start', { ephemeral: true });

  await expect(conn.sendRequest('thread/resume', { threadId: 'thread-1' })).rejects.toThrow(
    'no rollout found for thread id thread-1',
  );
});
