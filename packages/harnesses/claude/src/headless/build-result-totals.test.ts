import { expect, test } from 'bun:test';
import { buildResultTotals } from './build-result-totals';

test('it sums the token counts of every model and keeps the split by model', () => {
  const totals = buildResultTotals({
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
  });

  expect(totals).toStrictEqual({
    inputTokens: 1300,
    outputTokens: 70,
    cacheReadTokens: 4000,
    cacheWriteTokens: 200,
    costUsd: 0.012,
    turns: 4,
    durationMs: 0,
    models: {
      'model-a': {
        inputTokens: 1000,
        outputTokens: 50,
        cacheReadTokens: 4000,
        cacheWriteTokens: 200,
        costUsd: 0.01,
        turns: null,
        durationMs: 0,
        models: {},
      },
      'model-b': {
        inputTokens: 300,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.002,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  });
});
