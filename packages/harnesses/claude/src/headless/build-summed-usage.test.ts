import { expect, test } from 'bun:test';
import { buildSummedUsage } from './build-summed-usage';

test("it adds up the counters of two usages and each shared model's usage, and keeps the later turn count", () => {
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
    turns: 1,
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

test.each([
  { first: null, second: null, costUsd: null },
  { first: null, second: 0.5, costUsd: 0.5 },
  { first: 0.25, second: null, costUsd: 0.25 },
])('it sums a cost of $first and $second as $costUsd', (row) => {
  const usage = buildSummedUsage(
    {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: row.first,
      turns: null,
      durationMs: 0,
      models: {},
    },
    {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: row.second,
      turns: null,
      durationMs: 0,
      models: {},
    },
  );

  expect(usage).toStrictEqual({
    inputTokens: 2,
    outputTokens: 2,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: row.costUsd,
    turns: null,
    durationMs: 0,
    models: {},
  });
});

test('it keeps the usage of a model whose name an object inherits, such as constructor, as the later usage reports it', () => {
  const constructorUsage = {
    inputTokens: 5,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.001,
    turns: null,
    durationMs: 0,
    models: {},
  };

  const usage = buildSummedUsage(
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      turns: 1,
      durationMs: 0,
      models: {},
    },
    {
      inputTokens: 5,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.001,
      turns: 1,
      durationMs: 0,
      models: { constructor: constructorUsage },
    },
  );

  expect(usage.models).toStrictEqual({ constructor: constructorUsage });
});
