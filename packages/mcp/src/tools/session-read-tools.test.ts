import { expect, test } from 'bun:test';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildStubHeadlessTurns } from '@atc/daemon/test-utils/build-stub-headless-turns';
import { startTestDaemon } from '@atc/daemon/test-utils/start-test-daemon';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { waitFor } from '@zgeoff/testing';
import { startInProcessMCP } from '../test-utils/start-in-process-mcp';

async function setupTest() {
  const headless = buildStubHeadlessTurns();

  const daemon = await startTestDaemon({
    prefix: 'atc-session-read-tools-',
    options: () => ({
      adapter: buildMockAgentAdapter({ headless: headless.headless }),
      startProcess: headless.startProcess,
    }),
  });

  const mcp = await startInProcessMCP({ socketPath: daemon.socketPath, build: daemon.build });

  return { daemon, headless, mcp };
}

test('it reads an earlier turn by its number, with its own end, while result holds the reply of the latest turn', async () => {
  const ctx = await setupTest();

  ctx.headless.endNextTurnWith({
    kind: 'result',
    result: 'the parser is tidy',
    output: null,
    usage: buildMockTurnUsage(),
  });

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    mode: 'headless',
    prompt: 'tidy the parser',
  });

  const session = getRecord(spawned, 'session')['id'];

  await waitFor(async () => {
    const read = await ctx.mcp.sendToolCall('atc_session_get', { session, turn: 1 });

    expect(read.structured?.['turn']).toMatchObject({ state: 'ended' });
  });

  ctx.headless.endNextTurnWith({
    kind: 'result',
    result: 'the lexer is tidy',
    output: null,
    usage: buildMockTurnUsage(),
  });

  await ctx.mcp.sendToolCall('atc_terminal_type', { session, text: 'tidy the lexer' });

  await waitFor(async () => {
    const read = await ctx.mcp.sendToolCall('atc_session_get', { session });

    expect(read.structured?.['turn']).toMatchObject({ number: 2, state: 'ended' });
  });

  const read = await ctx.mcp.sendToolCall('atc_session_get', { session, turn: 1 });

  expect({
    result: read.structured?.['result'],
    turn: read.structured?.['turn'],
  }).toStrictEqual({
    result: 'the lexer is tidy',
    turn: {
      number: 1,
      state: 'ended',
      end: {
        kind: 'result',
        result: 'the parser is tidy',
        output: null,
        usage: expect.toBeObject(),
      },
    },
  });
});

test('it reads the latest turn when the call gives no turn, a queued one included', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    mode: 'headless',
    prompt: 'tidy the parser',
  });

  const session = getRecord(spawned, 'session')['id'];

  await ctx.headless.waitForTurn(0);
  await ctx.mcp.sendToolCall('atc_terminal_type', { session, text: 'tidy the lexer' });

  const read = await ctx.mcp.sendToolCall('atc_session_get', { session });

  expect(read.structured?.['turn']).toStrictEqual({
    number: 2,
    state: 'queued',
    end: null,
  });
});

test('it answers turn null for a turn number the session holds no turn for', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    mode: 'headless',
    prompt: 'tidy the parser',
  });

  const session = getRecord(spawned, 'session')['id'];

  await ctx.headless.waitForTurn(0);

  const read = await ctx.mcp.sendToolCall('atc_session_get', { session, turn: 99 });

  expect({ isError: read.isError, turn: read.structured?.['turn'] }).toStrictEqual({
    isError: undefined,
    turn: null,
  });
});

test.each([
  ['zero', 0],
  ['a fraction', 1.5],
  ['a string', '1'],
])('it refuses a turn that is %s before it reaches the daemon', async (_case, turn) => {
  const ctx = await setupTest();
  const read = await ctx.mcp.sendToolCall('atc_session_get', { session: 's-1', turn });

  expect({ isError: read.isError, text: read.text }).toStrictEqual({
    isError: true,
    text: expect.stringContaining(
      'Input validation error: Invalid arguments for tool atc_session_get',
    ),
  });
});
