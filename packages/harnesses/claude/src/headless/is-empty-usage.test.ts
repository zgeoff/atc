import { expect, test } from 'bun:test';
import { isEmptyUsage } from './is-empty-usage';

test.each([
  { title: 'no tokens and no cost', inputTokens: 0, costUsd: 0, expected: true },
  { title: 'input tokens', inputTokens: 12, costUsd: 0, expected: false },
  { title: 'a cost', inputTokens: 0, costUsd: 0.001, expected: false },
])('it reads usage with $title as empty: $expected', (row) => {
  expect(
    isEmptyUsage({
      inputTokens: row.inputTokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: row.costUsd,
      turns: 1,
      durationMs: 0,
      models: {},
    }),
  ).toBe(row.expected);
});
