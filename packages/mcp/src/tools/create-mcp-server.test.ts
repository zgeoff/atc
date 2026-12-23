import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { isRecord } from '@atc/core';
import { getRecord } from '@atc/core/test-utils/get-record';
import { createFleetRouter } from '@atc/fleet-api';
import type { FleetCaller } from '@atc/fleet-api';
import { buildMockAgentList } from '@atc/fleet-api/test-utils/build-mock-agent-list';
import { buildStubFleetCaller } from '@atc/fleet-api/test-utils/build-stub-fleet-caller';
import { createDaemonClient } from '@atc/protocol/client';
import { buildMockSessionDescriptor } from '@atc/protocol/test-utils/build-mock-session-descriptor';
import { GRANT_SCOPES, LOCAL_FLEET_CONTRACT, toSessionID } from '@atcx/contract';
import type { GrantScope } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createMCPServer } from './create-mcp-server';
import { createTransportCaller } from './create-transport-caller';

async function setupTest(
  caller: FleetCaller,
  scopes?: readonly GrantScope[],
  readCurrentScopes?: () => Promise<readonly GrantScope[] | null>,
) {
  const server = createMCPServer({
    caller,
    router: createFleetRouter({ caller, contract: LOCAL_FLEET_CONTRACT }),
    principal: null,
    scopes: scopes ?? GRANT_SCOPES,
    build: 'atc/test-build',
    toolContext: { callerSessionID: null },
    ...(readCurrentScopes === undefined ? {} : { readCurrentScopes }),
  });

  const [client, served] = InMemoryTransport.createLinkedPair();
  const answers: unknown[] = [];

  // the SDK's transport takes its message callback as a property, with no addEventListener
  // oxlint-disable-next-line unicorn/prefer-add-event-listener
  client.onmessage = (message) => {
    answers.push(message);
  };

  await server.connect(served);
  await client.start();

  registerTestCleanup(() => server.close());

  await client.send({
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'atc-test', version: '1.0.0' },
    },
  });

  return { client, answers };
}

test('it answers a tool list with an error when no daemon listens on the socket', async () => {
  const temporaryDirectory = createTempDir('atc-create-mcp-server-');

  const caller = createTransportCaller(
    join(temporaryDirectory.path, 'daemon.sock'),
    'atc/test-build',
    (path) => createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  const ctx = await setupTest(caller);

  await ctx.client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect(ctx.answers).toPartiallyContain({
    jsonrpc: '2.0',
    id: 1,
    error: { code: -32_603, message: expect.toBeString(), data: expect.toBeObject() },
  });
});

test('it refuses a tool call with an argument its schema does not list before it reaches the daemon', async () => {
  const caller = buildStubFleetCaller();

  const ctx = await setupTest(caller);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'atc_message_send',
      arguments: { session: 's1', text: 'hello', from: 'someone-else' },
    },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect(ctx.answers).toPartiallyContain({
    jsonrpc: '2.0',
    id: 1,
    result: {
      content: [
        {
          type: 'text',
          text: 'Input validation error: Invalid arguments for tool atc_message_send: data must NOT have additional properties',
        },
      ],
      isError: true,
    },
  });

  expect(caller.requests).toStrictEqual([]);
});

test('it lists a tool outside the one scope a caller holds', async () => {
  const ctx = await setupTest(buildStubFleetCaller(), ['read']);

  await ctx.client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect(ctx.answers).toPartiallyContain({
    id: 1,
    result: {
      tools: expect.arrayContaining([expect.objectContaining({ name: 'atc_session_stop' })]),
    },
  });
});

test('it names the registered agents in the spawn tool to a caller holding the read scope', async () => {
  const caller = buildStubFleetCaller({
    answer: () => buildMockAgentList([{ id: 'claude', installed: true }]),
  });

  const ctx = await setupTest(caller, ['read', 'spawn']);

  await ctx.client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  const listed = ctx.answers.find((answer) => isRecord(answer) && answer['id'] === 1);

  invariant(isRecord(listed));

  const tools = getRecord(listed, 'result')['tools'];

  invariant(Array.isArray(tools));

  const spawn: unknown = tools.find(
    (tool) => isRecord(tool) && tool['name'] === 'atc_session_spawn',
  );

  expect(caller.requests).toStrictEqual([{ method: 'agents.list', params: {} }]);

  expect(spawn).toMatchObject({
    inputSchema: {
      properties: {
        agent: { description: expect.stringContaining('the host registered: claude.') },
      },
    },
  });
});

test('it refuses a spawn that grants the new session a scope the caller does not hold before it reaches the daemon', async () => {
  const caller = buildStubFleetCaller({ answer: () => ({}) });

  const ctx = await setupTest(caller, ['read', 'spawn']);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'atc_session_spawn',
      arguments: { cwd: '/work/repo', atcAccess: ['read', 'kill'] },
    },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({
      id: 1,
      result: {
        content: [
          {
            type: 'text',
            text: 'insufficient_scope: atcAccess grants kill, which this token does not hold; ask the owner to approve this connector again with kill ticked',
          },
        ],
        structuredContent: { code: 'insufficient_scope' },
        isError: true,
      },
    });
  });

  expect(caller.requests).toStrictEqual([]);
});

test('it refuses a spawn that grants an unheld scope twice as insufficient_scope', async () => {
  const caller = buildStubFleetCaller();

  const ctx = await setupTest(caller, ['read', 'spawn']);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'atc_session_spawn',
      arguments: { cwd: '/work/repo', atcAccess: ['kill', 'kill'] },
    },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({
      id: 1,
      result: {
        content: [
          {
            type: 'text',
            text: 'insufficient_scope: atcAccess grants kill, kill, which this token does not hold; ask the owner to approve this connector again with kill ticked',
          },
        ],
        structuredContent: { code: 'insufficient_scope' },
        isError: true,
      },
    });
  });

  expect(caller.requests).toStrictEqual([]);
});

test('it answers a caller error with no code as its plain message and no structured content', async () => {
  const caller = buildStubFleetCaller({
    answer: () => {
      throw new Error('daemon connection closed');
    },
  });

  const ctx = await setupTest(caller);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'atc_session_get', arguments: { session: 's1' } },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({
      id: 1,
      result: {
        content: [{ type: 'text', text: 'daemon connection closed' }],
        isError: true,
      },
    });
  });
});

test('it passes a spawn that grants the new session scopes the caller holds to the daemon', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({ session: buildMockSessionDescriptor({ id: toSessionID('s-2') }) }),
  });

  const ctx = await setupTest(caller, ['read', 'spawn']);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'atc_session_spawn',
      arguments: { cwd: '/work/repo', atcAccess: ['read'] },
    },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({
      id: 1,
      result: {
        content: expect.toBeArray(),
        structuredContent: expect.objectContaining({ id: 's-2' }),
      },
    });
  });

  expect(caller.requests).toStrictEqual([
    {
      method: 'session.spawn',
      params: {
        cwd: '/work/repo',
        name: '',
        prompt: '',
        atcAccess: ['read'],
        idempotencyKey: expect.toBeString(),
        cols: 100,
        rows: 30,
      },
    },
  ]);
});

test('it reads no agents for a caller without the read scope', async () => {
  const caller = buildStubFleetCaller({
    answer: () => buildMockAgentList([{ id: 'claude', installed: true }]),
  });

  const ctx = await setupTest(caller, ['spawn']);

  await ctx.client.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect(caller.requests).toStrictEqual([]);
});

test('it returns the code and the problem of a refused call as structured content', async () => {
  const caller = buildStubFleetCaller({
    answer: () => {
      throw new AtcError('unsupported_operation', 'the host has no room', {
        problem: 'ram_budget_exceeded',
        session: 'harbor/s-9',
      });
    },
  });

  const ctx = await setupTest(caller);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'atc_session_get', arguments: { session: 's-1' } },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect(ctx.answers).toPartiallyContain({
    id: 1,
    result: {
      content: [{ type: 'text', text: 'unsupported_operation: the host has no room' }],
      structuredContent: { code: 'unsupported_operation', problem: 'ram_budget_exceeded' },
      isError: true,
    },
  });
});

test('it returns the code alone for a refusal that carries no problem', async () => {
  const caller = buildStubFleetCaller({
    answer: () => {
      throw new AtcError('no_such_session', 'no session', { session: 'harbor/s-9' });
    },
  });

  const ctx = await setupTest(caller);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'atc_session_get', arguments: { session: 's-1' } },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect(ctx.answers).toPartiallyContain({
    id: 1,
    result: expect.objectContaining({
      structuredContent: { code: 'no_such_session' },
      isError: true,
    }),
  });
});

test('it names the error shape in the server instructions', async () => {
  const ctx = await setupTest(buildStubFleetCaller());

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 0 });
  });

  const initialized = ctx.answers.find((answer) => isRecord(answer) && answer['id'] === 0);

  invariant(isRecord(initialized));

  expect(getRecord(initialized, 'result')['instructions']).toInclude(
    'structuredContent { code, problem }',
  );
});

test('it withholds the data of a full transcript read whose caller lost the transcript scope while the call waited', async () => {
  const caller = buildStubFleetCaller({
    answer: () => ({ rows: [], cursor: 'c-1', more: false }),
  });

  const ctx = await setupTest(caller, ['transcript'], () => Promise.resolve(['read']));

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'atc_transcript_read', arguments: { session: 's-1', detail: 'full' } },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect(ctx.answers.at(-1)).toMatchObject({
    id: 1,
    result: { isError: true, structuredContent: { code: 'insufficient_scope' } },
  });
});

test('it passes the mode, outputSchema, tools, skills and permissionMode of a spawn to the daemon', async () => {
  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-3') });
  const caller = buildStubFleetCaller({ answer: () => ({ session: descriptor, turn: 1 }) });

  const ctx = await setupTest(caller);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'atc_session_spawn',
      arguments: {
        cwd: '/work/repo',
        prompt: 'What is two plus two?',
        mode: 'headless',
        outputSchema: {
          type: 'object',
          properties: { answer: { type: 'number' } },
          required: ['answer'],
        },
        tools: ['Read', 'Grep'],
        skills: ['~/skills/review'],
        permissionMode: 'dontAsk',
      },
    },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect({ requests: caller.requests, answer: ctx.answers.at(-1) }).toStrictEqual({
    requests: [
      {
        method: 'session.spawn',
        params: {
          cwd: '/work/repo',
          name: '',
          prompt: 'What is two plus two?',
          idempotencyKey: expect.toBeString(),
          cols: 100,
          rows: 30,
          mode: 'headless',
          outputSchema: {
            type: 'object',
            properties: { answer: { type: 'number' } },
            required: ['answer'],
          },
          tools: ['Read', 'Grep'],
          skills: ['~/skills/review'],
          permissionMode: 'dontAsk',
        },
      },
    ],
    answer: {
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ ...descriptor, turn: 1 }, null, 2) }],
        structuredContent: { ...descriptor, turn: 1 },
      },
    },
  });
});

test('it refuses a spawn with permissionMode bypassPermissions before it reaches the daemon', async () => {
  const caller = buildStubFleetCaller();

  const ctx = await setupTest(caller);

  await ctx.client.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'atc_session_spawn',
      arguments: { cwd: '/work/repo', permissionMode: 'bypassPermissions' },
    },
  });

  await waitFor(() => {
    expect(ctx.answers).toPartiallyContain({ id: 1 });
  });

  expect({ answer: ctx.answers.at(-1), requests: caller.requests }).toStrictEqual({
    answer: {
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [
          {
            type: 'text',
            text: expect.toInclude(
              'data/permissionMode must be equal to one of the allowed values',
            ),
          },
        ],
        isError: true,
      },
    },
    requests: [],
  });
});
