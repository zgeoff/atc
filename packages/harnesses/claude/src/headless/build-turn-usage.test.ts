import { expect, test } from 'bun:test';
import { buildTurnUsage } from './build-turn-usage';

test('it reports the totals of a first turn as its usage, dropping a model the turn left unused', () => {
  const usage = buildTurnUsage(
    {
      inputTokens: 1000,
      outputTokens: 50,
      cacheReadTokens: 4000,
      cacheWriteTokens: 200,
      costUsd: 0.01,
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
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
    undefined,
  );

  expect(usage).toStrictEqual({
    inputTokens: 1000,
    outputTokens: 50,
    cacheReadTokens: 4000,
    cacheWriteTokens: 200,
    costUsd: 0.01,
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
    },
  });
});

test('it subtracts the prior totals of a resumed session, dropping a model this turn left unused', () => {
  const usage = buildTurnUsage(
    {
      inputTokens: 1900,
      outputTokens: 110,
      cacheReadTokens: 9000,
      cacheWriteTokens: 260,
      costUsd: 0.032,
      turns: 2,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 1600,
          outputTokens: 90,
          cacheReadTokens: 9000,
          cacheWriteTokens: 260,
          costUsd: 0.03,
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
    },
    {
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
    },
  );

  expect(usage).toStrictEqual({
    inputTokens: 600,
    outputTokens: 40,
    cacheReadTokens: 5000,
    cacheWriteTokens: 60,
    costUsd: 0.02,
    turns: 2,
    durationMs: 0,
    models: {
      'model-a': {
        inputTokens: 600,
        outputTokens: 40,
        cacheReadTokens: 5000,
        cacheWriteTokens: 60,
        costUsd: 0.02,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  });
});

test('it reports the whole totals as the usage of a turn whose totals fell below the prior totals', () => {
  const usage = buildTurnUsage(
    {
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.001,
      turns: 1,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 10,
          outputTokens: 2,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.001,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
    {
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.01,
      turns: 3,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 100,
          outputTokens: 20,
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

  expect(usage).toStrictEqual({
    inputTokens: 10,
    outputTokens: 2,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.001,
    turns: 1,
    durationMs: 0,
    models: {
      'model-a': {
        inputTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.001,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  });
});

test('it subtracts the prior totals of a turn whose total cost dipped below them by rounding', () => {
  const usage = buildTurnUsage(
    {
      inputTokens: 150,
      outputTokens: 30,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.2999999999,
      turns: 1,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 150,
          outputTokens: 30,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.2999999999,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
    {
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.3,
      turns: 3,
      durationMs: 0,
      models: {
        'model-a': {
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.3,
          turns: null,
          durationMs: 0,
          models: {},
        },
      },
    },
  );

  expect(usage).toStrictEqual({
    inputTokens: 50,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 1,
    durationMs: 0,
    models: {
      'model-a': {
        inputTokens: 50,
        outputTokens: 10,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  });
});

test('it reports no usage when a crashed run reports zeroed totals', () => {
  const usage = buildTurnUsage(
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      turns: 0,
      durationMs: 0,
      models: {},
    },
    {
      inputTokens: 1300,
      outputTokens: 70,
      cacheReadTokens: 4000,
      cacheWriteTokens: 200,
      costUsd: 0.012,
      turns: 4,
      durationMs: 0,
      models: {},
    },
  );

  expect(usage).toStrictEqual({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 0,
    durationMs: 0,
    models: {},
  });
});
