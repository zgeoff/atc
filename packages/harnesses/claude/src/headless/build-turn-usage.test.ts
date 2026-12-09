import { expect, test } from 'bun:test';
import { buildTurnUsage } from './build-turn-usage';

test('it sums the token counts of every model and keeps the split by model', () => {
  const usage = buildTurnUsage(
    {
      modelUsage: {
        'model-a': {
          inputTokens: 1000,
          outputTokens: 50,
          cacheReadInputTokens: 4000,
          cacheCreationInputTokens: 200,
          costUSD: 0.01,
        },
        'model-b': {
          inputTokens: 300,
          outputTokens: 20,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUSD: 0.002,
        },
      },
      total_cost_usd: 0.012,
      num_turns: 4,
    },
    undefined,
    2500,
  );

  expect(usage).toStrictEqual({
    inputTokens: 1300,
    outputTokens: 70,
    cacheReadTokens: 4000,
    cacheWriteTokens: 200,
    costUsd: 0.012,
    turns: 4,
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
      'model-b': {
        inputTokens: 300,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.002,
        turns: null,
        durationMs: 2500,
        models: {},
      },
    },
  });
});

test('it subtracts the prior totals of a resumed session, dropping a model this turn left unused', () => {
  const prior = {
    inputTokens: 1300,
    outputTokens: 70,
    cacheReadTokens: 4000,
    cacheWriteTokens: 200,
    costUsd: 0.012,
    turns: 4,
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
      'model-b': {
        inputTokens: 300,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.002,
        turns: null,
        durationMs: 2500,
        models: {},
      },
    },
  };

  const usage = buildTurnUsage(
    {
      modelUsage: {
        'model-a': {
          inputTokens: 1600,
          outputTokens: 90,
          cacheReadInputTokens: 9000,
          cacheCreationInputTokens: 260,
          costUSD: 0.03,
        },
        'model-b': {
          inputTokens: 300,
          outputTokens: 20,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUSD: 0.002,
        },
      },
      total_cost_usd: 0.032,
      num_turns: 2,
    },
    prior,
    1800,
  );

  expect(usage).toStrictEqual({
    inputTokens: 600,
    outputTokens: 40,
    cacheReadTokens: 5000,
    cacheWriteTokens: 60,
    costUsd: 0.02,
    turns: 2,
    durationMs: 1800,
    models: {
      'model-a': {
        inputTokens: 600,
        outputTokens: 40,
        cacheReadTokens: 5000,
        cacheWriteTokens: 60,
        costUsd: 0.02,
        turns: null,
        durationMs: 1800,
        models: {},
      },
    },
  });
});

test('it reports no usage below zero when a crashed run reports zeroed totals', () => {
  const usage = buildTurnUsage(
    { modelUsage: {}, total_cost_usd: 0, num_turns: 0 },
    {
      inputTokens: 1300,
      outputTokens: 70,
      cacheReadTokens: 4000,
      cacheWriteTokens: 200,
      costUsd: 0.012,
      turns: 4,
      durationMs: 2500,
      models: {},
    },
    300,
  );

  expect(usage).toStrictEqual({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 0,
    durationMs: 300,
    models: {},
  });
});
