import { expect, test } from 'bun:test';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { toAgentSessionID } from '@atcx/contract';
import type { JsonSchema, TurnUsage } from '@atcx/contract';
import { buildMockClaudeResultLine } from '../test-utils/build-mock-claude-result-line';
import { buildRecordedClaudeStream } from '../test-utils/build-recorded-claude-stream';
import { createClaudeTurnReader } from './create-claude-turn-reader';

function setupTest() {
  return {
    readStream: (lines: readonly string[], priorTotals?: TurnUsage, outputSchema?: JsonSchema) => {
      const reader = createClaudeTurnReader({
        ...(priorTotals === undefined ? {} : { priorTotals }),
        ...(outputSchema === undefined ? {} : { outputSchema }),
      });

      return lines.flatMap((line) => reader.readLine(line));
    },
    readExitAfter: (lines: readonly string[]) => {
      const reader = createClaudeTurnReader({});

      for (const line of lines) {
        reader.readLine(line);
      }

      return reader.readExit();
    },
  };
}

test('it reads a recorded first turn as its agent session, its output, and a result end with the structured output and usage', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedClaudeStream('result'));

  const usage = {
    inputTokens: 2,
    outputTokens: 52,
    cacheReadTokens: 0,
    cacheWriteTokens: 120_857,
    costUsd: 0.120988,
    turns: 2,
    durationMs: 0,
    models: {
      'claude-haiku-5-5': {
        inputTokens: 2,
        outputTokens: 52,
        cacheReadTokens: 0,
        cacheWriteTokens: 120_857,
        costUsd: 0.120988,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  };

  expect(readings).toStrictEqual([
    {
      kind: 'started',
      agentSessionID: toAgentSessionID('0d6f2c4e-7a1b-4c3d-9e8f-1a2b3c4d5e6f'),
    },
    { kind: 'output', text: '⚙ StructuredOutput {"answer":4}\r\n' },
    { kind: 'output', text: '— headless turn done: {"answer":4}\r\n' },
    {
      kind: 'end',
      end: { kind: 'result', result: '{"answer":4}', output: { answer: 4 }, usage },
      totals: usage,
    },
  ]);
});

test("it ends a recorded turn whose structured output the turn's schema refuses as an agent error", () => {
  const ctx = setupTest();

  const readings = ctx.readStream(buildRecordedClaudeStream('result'), undefined, {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  });

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the result has no structured output that matches the outputSchema',
      usage: expect.any(Object),
    },
    totals: expect.any(Object),
  });
});

test('it reports the usage of a recorded resumed turn as its totals minus the totals of the turn before', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(buildRecordedClaudeStream('resumed'), {
    inputTokens: 2,
    outputTokens: 52,
    cacheReadTokens: 0,
    cacheWriteTokens: 120_857,
    costUsd: 0.120988,
    turns: 2,
    durationMs: 0,
    models: {
      'claude-haiku-5-5': {
        inputTokens: 2,
        outputTokens: 52,
        cacheReadTokens: 0,
        cacheWriteTokens: 120_857,
        costUsd: 0.120988,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  });

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'result',
      result: '{"answer":5}',
      output: { answer: 5 },
      usage: {
        inputTokens: 2,
        outputTokens: 52,
        cacheReadTokens: 120_857,
        cacheWriteTokens: 133,
        costUsd: 0.00630685,
        turns: 2,
        durationMs: 0,
        models: {
          'claude-haiku-5-5': {
            inputTokens: 2,
            outputTokens: 52,
            cacheReadTokens: 120_857,
            cacheWriteTokens: 133,
            costUsd: 0.00630685,
            turns: null,
            durationMs: 0,
            models: {},
          },
        },
      },
    },
    totals: expect.objectContaining({ inputTokens: 4, outputTokens: 104 }),
  });
});

test('it ends a recorded max-turns error as an agent error that names the subtype', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedClaudeStream('max_turns'));

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'error_max_turns: Reached maximum number of turns (1)',
      usage: expect.objectContaining({ inputTokens: 2, outputTokens: 87 }),
    },
    totals: expect.any(Object),
  });
});

test('it ends a recorded turn that hit the account usage limit as usage_limit, keeping the prior totals', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedClaudeStream('usage_limit'));

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'failed',
      reason: 'usage_limit',
      detail: "You've hit your weekly limit · resets 5pm",
      usage: expect.any(Object),
    },
  });
});

test('it reads no end from a recorded stream that stopped with no result', () => {
  const ctx = setupTest();
  const readings = ctx.readStream(buildRecordedClaudeStream('no_result'));

  expect(readings.map((reading) => reading.kind)).toStrictEqual(['started', 'output']);
});

test('it ends a turn whose process exits with no result after a rejected rate limit event as usage_limit', () => {
  const ctx = setupTest();

  const end = ctx.readExitAfter([
    JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'rejected',
        rateLimitType: 'seven_day',
        overageStatus: 'rejected',
      },
    }),
  ]);

  expect(end).toStrictEqual({
    kind: 'failed',
    reason: 'usage_limit',
    detail: 'the stream ended with no result after a rejected rate limit event',
    usage: null,
  });
});

test.each([
  {
    title: 'a recorded stream that stopped with no result',
    lines: buildRecordedClaudeStream('no_result'),
  },
  {
    title: 'a rate limit event that a later one allows again',
    lines: [
      JSON.stringify({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' },
      }),
      JSON.stringify({
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' },
      }),
    ],
  },
])('it reports no end for a process that exits after $title', (row) => {
  const ctx = setupTest();

  expect(ctx.readExitAfter(row.lines)).toBeNull();
});

test.each([
  { title: 'a line that is not JSON', line: 'Warning: something on stdout' },
  { title: 'a user message', line: JSON.stringify({ type: 'user', message: { content: [] } }) },
  {
    title: 'a result with no totals',
    line: JSON.stringify({ type: 'result', subtype: 'success' }),
  },
])('it reads nothing from $title', (row) => {
  const ctx = setupTest();

  expect(ctx.readStream([row.line])).toStrictEqual([]);
});

test('it ends an error as an agent error once a later rate limit event allows the requests again', () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' },
    }),
    JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' },
    }),
    JSON.stringify(
      buildMockClaudeResultLine({ is_error: true, result: 'API Error: 529 Overloaded' }),
    ),
  ]);

  expect(readings.at(-1)).toMatchObject({
    kind: 'end',
    end: { kind: 'failed', reason: 'agent_error', detail: 'API Error: 529 Overloaded' },
  });
});

test('it ends an error as usage_limit while another limit stays rejected', () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day' },
    }),
    JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' },
    }),
    JSON.stringify(buildMockClaudeResultLine({ is_error: true, result: 'API Error: 429' })),
  ]);

  expect(readings.at(-1)).toMatchObject({
    kind: 'end',
    end: { kind: 'failed', reason: 'usage_limit', detail: 'API Error: 429' },
  });
});

test('it reports the whole totals as the usage of a turn whose conversation reset', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(
    [
      JSON.stringify({ type: 'conversation_reset' }),
      JSON.stringify(
        buildMockClaudeResultLine({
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
        }),
      ),
    ],
    buildMockTurnUsage({ inputTokens: 500, costUsd: 0.02 }),
  );

  expect(readings.at(-1)).toMatchObject({
    kind: 'end',
    end: { kind: 'result', usage: { inputTokens: 900, outputTokens: 40, costUsd: 0.05 } },
  });
});

test('it reports the zeroed totals of a result after a conversation reset for the next turn', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(
    [
      JSON.stringify({ type: 'conversation_reset' }),
      JSON.stringify(buildMockClaudeResultLine({ total_cost_usd: 0, modelUsage: {} })),
    ],
    buildMockTurnUsage({ inputTokens: 100 }),
  );

  expect(readings.at(-1)).toMatchObject({
    kind: 'end',
    totals: { inputTokens: 0, outputTokens: 0, costUsd: 0, models: {} },
  });
});

test('it reads a conversation reset as a reset, so a turn that ends with no result still starts the totals again', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(
    [JSON.stringify({ type: 'conversation_reset' })],
    buildMockTurnUsage({ inputTokens: 100 }),
  );

  expect(readings).toStrictEqual([{ kind: 'reset' }]);
});

test('it reports no totals for a zeroed result with no conversation reset', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(
    [JSON.stringify(buildMockClaudeResultLine({ total_cost_usd: 0, modelUsage: {} }))],
    buildMockTurnUsage({ inputTokens: 100 }),
  );

  expect(readings.at(-1)).not.toContainKey('totals');
});

test("it keeps a later result's usage in one conversation, its totals minus the turn's prior totals, through a zeroed result", () => {
  const ctx = setupTest();

  const readings = ctx.readStream(
    [
      JSON.stringify(buildMockClaudeResultLine({ result: 'first', total_cost_usd: 0.012 })),
      JSON.stringify(
        buildMockClaudeResultLine({
          result: 'second',
          total_cost_usd: 0.03,
          modelUsage: {
            'model-a': {
              inputTokens: 2500,
              outputTokens: 90,
              cacheReadInputTokens: 4000,
              cacheCreationInputTokens: 200,
              costUSD: 0.03,
            },
          },
        }),
      ),
      JSON.stringify(
        buildMockClaudeResultLine({ result: 'crashed', total_cost_usd: 0, modelUsage: {} }),
      ),
    ],
    {
      inputTokens: 500,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.005,
      turns: 1,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 500,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.005,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  );

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'crashed',
      output: null,
      usage: {
        inputTokens: 2000,
        outputTokens: 70,
        cacheReadTokens: 4000,
        cacheWriteTokens: 200,
        costUsd: 0.025,
        turns: 3,
        durationMs: 0,
        models: {
          'model-a': {
            inputTokens: 2000,
            outputTokens: 70,
            cacheReadTokens: 4000,
            cacheWriteTokens: 200,
            costUsd: 0.025,
            turns: null,
            durationMs: 0,
            models: {},
          },
        },
      },
    },
  });
});

test('it adds up the usage of three conversations that two resets split, and reports the last one for the next turn', () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    JSON.stringify(
      buildMockClaudeResultLine({
        result: 'first',
        total_cost_usd: 0.01,
        modelUsage: {
          'model-a': {
            inputTokens: 100,
            outputTokens: 10,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 0.01,
          },
        },
      }),
    ),
    JSON.stringify({ type: 'conversation_reset' }),
    JSON.stringify(
      buildMockClaudeResultLine({
        result: 'second',
        total_cost_usd: 0.02,
        modelUsage: {
          'model-a': {
            inputTokens: 200,
            outputTokens: 10,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 0.02,
          },
        },
      }),
    ),
    JSON.stringify({ type: 'conversation_reset' }),
    JSON.stringify(
      buildMockClaudeResultLine({
        result: 'third',
        total_cost_usd: 0.03,
        modelUsage: {
          'model-a': {
            inputTokens: 300,
            outputTokens: 10,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 0.03,
          },
        },
      }),
    ),
  ]);

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'third',
      output: null,
      usage: {
        inputTokens: 600,
        outputTokens: 30,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.06,
        turns: 3,
        durationMs: 0,
        models: {
          'model-a': {
            inputTokens: 600,
            outputTokens: 30,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.06,
            turns: null,
            durationMs: 0,
            models: {},
          },
        },
      },
    },
    totals: {
      inputTokens: 300,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.03,
      turns: 3,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 300,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.03,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  });
});

test('it adds up the usage of the results on each side of counters that restart with no reset line', () => {
  const ctx = setupTest();

  const readings = ctx.readStream(
    [
      JSON.stringify(
        buildMockClaudeResultLine({
          result: 'first',
          total_cost_usd: 0.015,
          modelUsage: {
            'model-a': {
              inputTokens: 150,
              outputTokens: 15,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              costUSD: 0.015,
            },
          },
        }),
      ),
      JSON.stringify(
        buildMockClaudeResultLine({
          result: 'second',
          total_cost_usd: 0.004,
          modelUsage: {
            'model-a': {
              inputTokens: 40,
              outputTokens: 4,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              costUSD: 0.004,
            },
          },
        }),
      ),
    ],
    {
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.01,
      turns: 1,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.01,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  );

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'second',
      output: null,
      usage: {
        inputTokens: 90,
        outputTokens: 9,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.009,
        turns: 3,
        durationMs: 0,
        models: {
          'model-a': {
            inputTokens: 90,
            outputTokens: 9,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.009,
            turns: null,
            durationMs: 0,
            models: {},
          },
        },
      },
    },
    totals: {
      inputTokens: 40,
      outputTokens: 4,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.004,
      turns: 3,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 40,
          outputTokens: 4,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.004,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  });
});

test('it adds up the usage of the results on each side of a conversation reset', () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    JSON.stringify(buildMockClaudeResultLine({ result: 'first' })),
    JSON.stringify({ type: 'conversation_reset' }),
    JSON.stringify(
      buildMockClaudeResultLine({
        result: 'second',
        total_cost_usd: 0.004,
        modelUsage: {
          'model-a': {
            inputTokens: 300,
            outputTokens: 10,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            costUSD: 0.004,
          },
        },
      }),
    ),
  ]);

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'second',
      output: null,
      usage: {
        inputTokens: 1300,
        outputTokens: 60,
        cacheReadTokens: 4000,
        cacheWriteTokens: 200,
        costUsd: 0.016,
        turns: 3,
        durationMs: 0,
        models: {
          'model-a': {
            inputTokens: 1300,
            outputTokens: 60,
            cacheReadTokens: 4000,
            cacheWriteTokens: 200,
            costUsd: 0.016,
            turns: null,
            durationMs: 0,
            models: {},
          },
        },
      },
    },
    totals: {
      inputTokens: 300,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.004,
      turns: 3,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 300,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.004,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  });
});

test("it keeps an earlier result's usage, and reports no totals, for a later zeroed result", () => {
  const ctx = setupTest();

  const readings = ctx.readStream([
    JSON.stringify({ type: 'conversation_reset' }),
    JSON.stringify(buildMockClaudeResultLine({ result: 'first' })),
    JSON.stringify(
      buildMockClaudeResultLine({ result: 'crashed', total_cost_usd: 0, modelUsage: {} }),
    ),
  ]);

  expect(readings.at(-1)).toStrictEqual({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'crashed',
      output: null,
      usage: {
        inputTokens: 1000,
        outputTokens: 50,
        cacheReadTokens: 4000,
        cacheWriteTokens: 200,
        costUsd: 0.012,
        turns: 3,
        durationMs: 0,
        models: {
          'model-a': {
            inputTokens: 1000,
            outputTokens: 50,
            cacheReadTokens: 4000,
            cacheWriteTokens: 200,
            costUsd: 0.012,
            turns: null,
            durationMs: 0,
            models: {},
          },
        },
      },
    },
  });
});
