import { expect, test } from 'bun:test';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import type { TurnEnd, TurnUsage } from '@atcx/contract';
import { buildMockClaudeResultLine } from '../test-utils/build-mock-claude-result-line';
import { startClaudeHeadlessRun } from './start-claude-headless-run';
import type { ClaudeSDK, ClaudeStreamMessage } from './start-claude-headless-run';

type Script = (
  signal: AbortSignal,
) => Iterable<ClaudeStreamMessage> | AsyncIterable<ClaudeStreamMessage>;

function setupTest() {
  const ends: TurnEnd[] = [];
  const endTotals: (TurnUsage | undefined)[] = [];
  const output: string[] = [];
  const closed = Promise.withResolvers<void>();
  const firstEnd = Promise.withResolvers<void>();

  const start = (script: Script, priorTotals?: TurnUsage) => {
    const sdk: ClaudeSDK = {
      query: (params) => {
        const signal = params.options.abortController?.signal ?? new AbortController().signal;

        return (async function* scripted() {
          try {
            for await (const message of script(signal)) {
              yield message;
            }
          } finally {
            closed.resolve();
          }
        })();
      },
      USAGE_LIMIT_ERROR_PREFIXES: ["You've hit your"],
    };

    return startClaudeHeadlessRun(
      {
        cwd: '/work/widgets',
        prompt: 'fix the parser',
        reporterSocket: '/run/atc/atc.sock',
        claudeBin: 'claude',
        ...(priorTotals === undefined ? {} : { priorTotals }),
      },
      {
        onOutput: (text) => {
          output.push(text);
        },
        onEnd: (end, totals) => {
          ends.push(end);
          endTotals.push(totals);
          firstEnd.resolve();
        },
      },
      () => Promise.resolve(sdk),
    );
  };

  // Runs one turn whose stream is one result line, keeps its end, and answers its reported totals.
  const runTurn = (line: ClaudeStreamMessage, priorTotals: TurnUsage | undefined) => {
    const ended = Promise.withResolvers<TurnUsage | undefined>();
    const script: Script = () => [line];

    const sdk: ClaudeSDK = {
      query: async function* query() {
        for await (const message of script(new AbortController().signal)) {
          yield message;
        }
      },
      USAGE_LIMIT_ERROR_PREFIXES: [],
    };

    startClaudeHeadlessRun(
      {
        cwd: '/work/widgets',
        prompt: 'fix the parser',
        reporterSocket: '/run/atc/atc.sock',
        claudeBin: 'claude',
        ...(priorTotals === undefined ? {} : { priorTotals }),
      },
      {
        onOutput: () => {},
        onEnd: (end, totals) => {
          ends.push(end);
          ended.resolve(totals);
        },
      },
      () => Promise.resolve(sdk),
    );

    return ended.promise;
  };

  return {
    ends,
    endTotals,
    output,
    start,
    runTurn,
    closed: closed.promise,
    firstEnd: firstEnd.promise,
  };
}

test('it ends a stream that stops with no result as failed with no_result', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield { type: 'system' };
  });

  await ctx.closed;
  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'no_result',
      detail: 'the stream ended with no result',
      usage: null,
    },
  ]);
});

test('it reports one end for a stream that throws after its result', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    try {
      yield buildMockClaudeResultLine({ result: 'Fixed it.' });
    } finally {
      // oxlint-disable-next-line eslint/no-unsafe-finally -- the stream throws as the runner closes it
      throw new Error('the CLI exited with code 1');
    }
  });

  await ctx.closed;
  await ctx.firstEnd;

  expect(ctx.ends.map((end) => end.kind)).toStrictEqual(['result']);
});

test('it ends a success result with is_error true as an agent error', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield buildMockClaudeResultLine({ is_error: true, result: 'API Error: 500 Internal error' });
  });

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'API Error: 500 Internal error',
      usage: expect.any(Object),
    },
  ]);
});

test('it ends a turn that hit the account usage limit as usage_limit', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' },
    };

    yield buildMockClaudeResultLine({ is_error: true, result: 'API Error: 429' });
  });

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'usage_limit',
      detail: 'API Error: 429',
      usage: expect.any(Object),
    },
  ]);
});

test('it ends a throw that carries a usage limit text as usage_limit', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield { type: 'system' };
    throw new Error("You've hit your weekly limit · resets 5pm");
  });

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'usage_limit',
      detail: "headless run failed: You've hit your weekly limit · resets 5pm",
      usage: null,
    },
  ]);
});

test('it ends a throw before any result as an agent error', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield { type: 'system' };
    throw new Error('the CLI exited with code 1');
  });

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'headless run failed: the CLI exited with code 1',
      usage: null,
    },
  ]);
});

test('it ends a stopped turn as stopped with no usage, and reports nothing the stream does next', async () => {
  const ctx = setupTest();
  const waiting = Promise.withResolvers<void>();

  const handle = ctx.start(async function* script(signal) {
    yield { type: 'system' };
    waiting.resolve();

    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => {
        resolve();
      });
    });

    yield buildMockClaudeResultLine();
  });

  await waiting.promise;

  handle.stop();

  await ctx.closed;

  expect(ctx.ends).toStrictEqual([
    { kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null },
  ]);
});

test('it reports the usage of a resumed turn as the totals of its result minus the prior totals', async () => {
  const ctx = setupTest();

  ctx.start(
    function* script() {
      yield buildMockClaudeResultLine({
        num_turns: 2,
        total_cost_usd: 0.03,
        modelUsage: {
          'model-a': {
            inputTokens: 1600,
            outputTokens: 90,
            cacheReadInputTokens: 9000,
            cacheCreationInputTokens: 260,
            costUSD: 0.03,
          },
        },
      });
    },
    {
      inputTokens: 1000,
      outputTokens: 50,
      cacheReadTokens: 4000,
      cacheWriteTokens: 200,
      costUsd: 0.01,
      turns: 3,
      durationMs: 2500,
      models: {
        'model-a': {
          inputTokens: 1000,
          outputTokens: 50,
          cacheReadTokens: 4000,
          cacheWriteTokens: 200,
          costUsd: 0.01,
          turns: null,
          durationMs: 2500,
          models: {},
        },
      },
    },
  );

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'result',
      result: 'Fixed the failing parser test.',
      output: null,
      usage: {
        inputTokens: 600,
        outputTokens: 40,
        cacheReadTokens: 5000,
        cacheWriteTokens: 60,
        costUsd: 0.02,
        turns: 2,
        durationMs: expect.toBeNumber(),
        models: {
          'model-a': {
            inputTokens: 600,
            outputTokens: 40,
            cacheReadTokens: 5000,
            cacheWriteTokens: 60,
            costUsd: 0.02,
            turns: null,
            durationMs: expect.toBeNumber(),
            models: {},
          },
        },
      },
    },
  ]);
});

test('it forwards no output that the stream yields after a stop', async () => {
  const ctx = setupTest();
  const waiting = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();

  const handle = ctx.start(async function* script() {
    yield { type: 'system' };
    waiting.resolve();

    await released.promise;

    yield { type: 'assistant', message: { content: [{ type: 'text', text: 'late' }] } };
    yield buildMockClaudeResultLine();
  });

  await waiting.promise;

  handle.stop();
  released.resolve();

  await ctx.closed;

  expect({ ends: ctx.ends.map((end) => end.kind), output: ctx.output }).toStrictEqual({
    ends: ['failed'],
    output: [],
  });
});

test('it ends a stream that stops with no result after the account hit its usage limit as usage_limit', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' },
    };
  });

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'usage_limit',
      detail: 'the stream ended with no result',
      usage: null,
    },
  ]);
});

test('it ends an error as an agent error once a later rate limit event allows the requests again', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' },
    };

    yield {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' },
    };

    yield buildMockClaudeResultLine({ is_error: true, result: 'API Error: 529 Overloaded' });
  });

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'API Error: 529 Overloaded',
      usage: expect.any(Object),
    },
  ]);
});

test.each([
  { title: 'after the totals reset', inputTotals: [100, 10, 20], inputUsage: [100, 10, 10] },
  { title: 'after a zeroed crash result', inputTotals: [100, 0, 130], inputUsage: [100, 0, 30] },
])(
  'it reports each turn its own input tokens $title, given the totals each turn reported',
  async (row) => {
    const ctx = setupTest();
    let priorTotals: TurnUsage | undefined;

    for (const inputTokens of row.inputTotals) {
      const totals = await ctx.runTurn(
        buildMockClaudeResultLine({
          total_cost_usd: 0,
          modelUsage: {
            'model-a': {
              inputTokens,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              costUSD: 0,
            },
          },
        }),
        priorTotals,
      );

      priorTotals = totals ?? priorTotals;
    }

    expect(ctx.ends).toStrictEqual(
      row.inputUsage.map((inputTokens) =>
        expect.objectContaining({ usage: expect.objectContaining({ inputTokens }) }),
      ),
    );
  },
);

test('it reports the whole totals as the usage of a turn whose conversation reset', async () => {
  const ctx = setupTest();

  ctx.start(
    function* script() {
      yield { type: 'conversation_reset' };

      yield buildMockClaudeResultLine({
        total_cost_usd: 0.05,
        modelUsage: {
          'model-a': {
            inputTokens: 900,
            outputTokens: 40,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 0.05,
          },
        },
      });
    },
    {
      inputTokens: 500,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.02,
      turns: 3,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 500,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.02,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  );

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    expect.objectContaining({
      kind: 'result',
      usage: expect.objectContaining({ inputTokens: 900, outputTokens: 40, costUsd: 0.05 }),
    }),
  ]);
});

test.each([
  {
    title: 'a zeroed result',
    line: buildMockClaudeResultLine({ total_cost_usd: 0, modelUsage: {} }),
  },
  { title: 'no result', line: { type: 'system' } as const },
])(
  'it reports zeroed totals for the next turn when the conversation reset and the turn ends with $title',
  async (row) => {
    const ctx = setupTest();

    ctx.start(
      function* script() {
        yield { type: 'conversation_reset' };
        yield row.line;
      },
      buildMockTurnUsage({ inputTokens: 100 }),
    );

    await ctx.closed;
    await ctx.firstEnd;

    expect(ctx.endTotals).toStrictEqual([
      {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
        turns: expect.any(Number),
        durationMs: expect.any(Number),
        models: {},
      },
    ]);
  },
);

test('it ends an error as usage_limit while another limit stays rejected', async () => {
  const ctx = setupTest();

  ctx.start(function* script() {
    yield {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' },
    };

    yield {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' },
    };

    yield buildMockClaudeResultLine({ is_error: true, result: 'API Error: 429' });
  });

  await ctx.firstEnd;

  expect(ctx.ends).toStrictEqual([
    {
      kind: 'failed',
      reason: 'usage_limit',
      detail: 'API Error: 429',
      usage: expect.any(Object),
    },
  ]);
});
