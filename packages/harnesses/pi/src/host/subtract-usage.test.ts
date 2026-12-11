import { expect, test } from 'bun:test';
import { subtractUsage } from './subtract-usage';

test('it reports the tokens and cost a model used across the turn', () => {
  const before = {
    models: {
      'anthropic/claude-opus': {
        input: 100,
        output: 20,
        cacheRead: 1000,
        cacheWrite: 50,
        cost: { total: 0.25 },
      },
    },
  };

  const after = {
    models: {
      'anthropic/claude-opus': {
        input: 160,
        output: 45,
        cacheRead: 3000,
        cacheWrite: 80,
        cost: { total: 0.75 },
      },
    },
  };

  expect(subtractUsage(after, before, 2)).toStrictEqual({
    inputTokens: 60,
    outputTokens: 25,
    cacheReadTokens: 2000,
    cacheWriteTokens: 30,
    costUsd: 0.5,
    turns: 2,
    durationMs: 0,
    models: {
      'anthropic/claude-opus': {
        inputTokens: 60,
        outputTokens: 25,
        cacheReadTokens: 2000,
        cacheWriteTokens: 30,
        costUsd: 0.5,
        turns: null,
        durationMs: 0,
        models: {},
      },
    },
  });
});

test('it counts a model the conversation first used in the turn whole', () => {
  const after = {
    models: {
      'openai/gpt-test': { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 1 } },
    },
  };

  expect(subtractUsage(after, { models: {} }, 1).models).toStrictEqual({
    'openai/gpt-test': {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 1,
      turns: null,
      durationMs: 0,
      models: {},
    },
  });
});

test('it leaves out a model the turn did not use', () => {
  const used = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 1 } };

  expect(
    subtractUsage(
      { models: { 'openai/gpt-test': used } },
      { models: { 'openai/gpt-test': used } },
      0,
    ),
  ).toStrictEqual({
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
