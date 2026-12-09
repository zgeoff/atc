import { expect, test } from 'bun:test';
import { buildPriorTotals } from './build-prior-totals';

test('it takes the usage of the first result as the totals of a session with none', () => {
  const usage = {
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
  };

  expect(buildPriorTotals(undefined, usage)).toStrictEqual(usage);
});

test('it adds the usage of a resumed turn to the prior totals, model by model', () => {
  const totals = buildPriorTotals(
    {
      inputTokens: 1000,
      outputTokens: 50,
      cacheReadTokens: 4000,
      cacheWriteTokens: 200,
      costUsd: 0.1,
      turns: 3,
      durationMs: 2500,
      models: {
        'model-a': {
          inputTokens: 1000,
          outputTokens: 50,
          cacheReadTokens: 4000,
          cacheWriteTokens: 200,
          costUsd: 0.1,
          turns: null,
          durationMs: 2500,
          models: {},
        },
      },
    },
    {
      inputTokens: 300,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.2,
      turns: 1,
      durationMs: 800,
      models: {
        'model-b': {
          inputTokens: 300,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.2,
          turns: null,
          durationMs: 800,
          models: {},
        },
      },
    },
  );

  expect(totals).toStrictEqual({
    inputTokens: 1300,
    outputTokens: 70,
    cacheReadTokens: 4000,
    cacheWriteTokens: 200,
    costUsd: 0.3,
    turns: 1,
    durationMs: 800,
    models: {
      'model-a': {
        inputTokens: 1000,
        outputTokens: 50,
        cacheReadTokens: 4000,
        cacheWriteTokens: 200,
        costUsd: 0.1,
        turns: null,
        durationMs: 2500,
        models: {},
      },
      'model-b': {
        inputTokens: 300,
        outputTokens: 20,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.2,
        turns: null,
        durationMs: 800,
        models: {},
      },
    },
  });
});
