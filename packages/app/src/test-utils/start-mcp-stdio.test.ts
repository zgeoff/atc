import { expect, onTestFinished, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeStubProgram } from '@atc/core/test-utils/write-stub-program';
import { buildStubMCPStdioServer } from '@atc/mcp/test-utils/build-stub-mcp-stdio-server';
import { toSettledResult } from '@zgeoff/std';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startMCPStdio } from './start-mcp-stdio';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-mcp-stdio-');

  return { home: temporaryDirectory.path };
}

test('it rejects a tool call whose response holds no result', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'no-result',
    buildStubMCPStdioServer([
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      '{"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"nope"}}',
    ]),
  );

  const server = await startMCPStdio({ home: ctx.home, command: [bin] });

  await expect(server.sendToolCall('atc_sessions_list', {})).rejects.toThrowWithMessage(
    TypeError,
    'tool call returned an unexpected result: {"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"nope"}}',
  );
});

test('it rejects a tool call whose result holds no text item', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'no-item',
    buildStubMCPStdioServer([
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      '{"jsonrpc":"2.0","id":2,"result":{"content":[]}}',
    ]),
  );

  const server = await startMCPStdio({ home: ctx.home, command: [bin] });

  await expect(server.sendToolCall('atc_sessions_list', {})).rejects.toThrowWithMessage(
    TypeError,
    'tool call returned an unexpected result: {"jsonrpc":"2.0","id":2,"result":{"content":[]}}',
  );
});

test('it rejects a tool call whose result holds two text items', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'two-items',
    buildStubMCPStdioServer([
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      '{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}}',
    ]),
  );

  const server = await startMCPStdio({ home: ctx.home, command: [bin] });

  await expect(server.sendToolCall('atc_sessions_list', {})).rejects.toThrowWithMessage(
    TypeError,
    'tool call returned an unexpected result: {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}}',
  );
});

test('it rejects a tool call whose structured content is not an object', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'scalar-structured',
    buildStubMCPStdioServer([
      '{"jsonrpc":"2.0","id":1,"result":{}}',
      '{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"5"}],"structuredContent":5}}',
    ]),
  );

  const server = await startMCPStdio({ home: ctx.home, command: [bin] });

  await expect(server.sendToolCall('atc_sessions_list', {})).rejects.toThrowWithMessage(
    TypeError,
    'tool call returned an unexpected result: {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"5"}],"structuredContent":5}}',
  );
});

test('it rejects a pending request once the server prints a line that is not JSON', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'not-json',
    buildStubMCPStdioServer(['{"jsonrpc":"2.0","id":1,"result":{}}', 'not json']),
  );

  const server = await startMCPStdio({ home: ctx.home, command: [bin] });

  await expect(server.sendToolCall('atc_sessions_list', {})).rejects.toThrowWithMessage(
    Error,
    'atc mcp stopped answering before request 2',
  );
});

test('it rejects a request whose write is still pending when the server closes its output', async () => {
  const ctx = setupTest();

  // The server never reads the second request, so its write waits on a full pipe until the stop.
  const bin = writeStubProgram(
    ctx.home,
    'closed-output',
    `#!/usr/bin/env bash
read -r _
printf '%s\\n' '{"jsonrpc":"2.0","id":1,"result":{}}'
read -r -n 1 _
exec >&-
: > "$0.closed"
exec sleep 60
`,
  );

  const server = await startMCPStdio({ home: ctx.home, command: [bin] });

  const request = toSettledResult(server.sendRequest('ping', { padding: 'x'.repeat(4_000_000) }));

  await waitFor(() => {
    expect(existsSync(`${bin}.closed`)).toBeTrue();
  });

  await server.stop();

  const settled = await request;

  expect(settled.status).toBe('rejected');
});

test('it resolves a second stop', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'stub-mcp',
    buildStubMCPStdioServer(['{"jsonrpc":"2.0","id":1,"result":{}}']),
  );

  const mcp = await startMCPStdio({ home: ctx.home, command: [bin] });

  await mcp.stop();

  await expect(mcp.stop()).resolves.toBeUndefined();
});

test('it stops a server whose initialize fails before rejecting', async () => {
  const ctx = setupTest();
  const bin = writeStubProgram(ctx.home, 'bad-init', buildStubMCPStdioServer(['not json']));
  const starting = startMCPStdio({ home: ctx.home, command: [bin] });

  await expect(starting).rejects.toThrowWithMessage(
    Error,
    'atc mcp stopped answering before request 1',
  );

  const recorded = await Bun.file(`${bin}.pid`).text();

  const pid = Number(recorded);

  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
});

test('it stops a server that answers its initialize with an error before rejecting', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'refused-init',
    buildStubMCPStdioServer([
      '{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad clientInfo"}}',
    ]),
  );

  const starting = startMCPStdio({ home: ctx.home, command: [bin] });

  await expect(starting).rejects.toThrowWithMessage(
    Error,
    'atc mcp refused the initialize: {"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad clientInfo"}}',
  );

  const recorded = await Bun.file(`${bin}.pid`).text();

  const pid = Number(recorded);

  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
});

test('it stops the server once the test finishes without a stop', async () => {
  const ctx = setupTest();

  const bin = writeStubProgram(
    ctx.home,
    'stub-mcp',
    buildStubMCPStdioServer([JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })]),
  );

  await startMCPStdio({ home: ctx.home, command: [bin] });

  const recorded = await Bun.file(`${bin}.pid`).text();

  const pid = Number(recorded);

  onTestFinished(() => {
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });
});
