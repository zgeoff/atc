import { expect, test } from 'bun:test';
import { buildMockTurnUsage } from './build-mock-turn-usage';

test('it builds a default turn usage with no split by model', () => {
  expect(buildMockTurnUsage()).toStrictEqual({
    inputTokens: expect.toBeNumber(),
    outputTokens: expect.toBeNumber(),
    cacheReadTokens: expect.toBeNumber(),
    cacheWriteTokens: expect.toBeNumber(),
    costUsd: expect.toBeNumber(),
    turns: expect.toBeNumber(),
    durationMs: expect.toBeNumber(),
    models: {},
  });
});

test('it applies overrides on top of the defaults', () => {
  expect(buildMockTurnUsage({ inputTokens: 40, costUsd: null })).toStrictEqual({
    inputTokens: 40,
    outputTokens: expect.toBeNumber(),
    cacheReadTokens: expect.toBeNumber(),
    cacheWriteTokens: expect.toBeNumber(),
    costUsd: null,
    turns: expect.toBeNumber(),
    durationMs: expect.toBeNumber(),
    models: {},
  });
});
