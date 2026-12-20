import { expect, test } from 'bun:test';
import { buildSummedUsage } from './build-summed-usage';

test('it adds up the counters of two usages, and the usage of each model they share', () => {
  const usage = buildSummedUsage(
    {
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 1000,
      cacheWriteTokens: 50,
      costUsd: 0.1,
      turns: 2,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: 1000,
          cacheWriteTokens: 50,
          costUsd: 0.1,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
    {
      inputTokens: 300,
      outputTokens: 30,
      cacheReadTokens: 0,
      cacheWriteTokens: 5,
      costUsd: 0.2,
      turns: 1,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 200,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 5,
          costUsd: 0.15,
          turns: null,
          durationMs: 0,
          models: {},
        },
        'model-b': {
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.05,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  );

  expect(usage).toStrictEqual({
    inputTokens: 400,
    outputTokens: 40,
    cacheReadTokens: 1000,
    cacheWriteTokens: 55,
    costUsd: 0.3,
    turns: 3,
    durationMs: 0,
    models: {
      'model-a': {
        inputTokens: 300,
        outputTokens: 30,
        cacheReadTokens: 1000,
        cacheWriteTokens: 55,
        costUsd: 0.25,
        turns: null,
        durationMs: 0,
        models: {},
      },
      'model-b': {
        inputTokens: 100,
        outputTokens: 10,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.05,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  });
});

test('it keeps a null cost or turn count null only when both usages have none', () => {
  const usage = buildSummedUsage(
    {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      turns: null,
      durationMs: 0,
      models: {},
    },
    {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.5,
      turns: null,
      durationMs: 0,
      models: {},
    },
  );

  expect({ costUsd: usage.costUsd, turns: usage.turns }).toStrictEqual({
    costUsd: 0.5,
    turns: null,
  });
});
