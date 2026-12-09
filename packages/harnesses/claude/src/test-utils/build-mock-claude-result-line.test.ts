import { expect, test } from 'bun:test';
import { buildMockClaudeResultLine } from './build-mock-claude-result-line';

test('it builds a successful result line with usage for one model', () => {
  expect(buildMockClaudeResultLine()).toStrictEqual({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Fixed the failing parser test.',
    num_turns: 3,
    total_cost_usd: 0.012,
    modelUsage: {
      'model-a': {
        inputTokens: 1000,
        outputTokens: 50,
        cacheReadInputTokens: 4000,
        cacheCreationInputTokens: 200,
        costUSD: 0.012,
      },
    },
  });
});

test('it applies overrides on top of the defaults', () => {
  expect(buildMockClaudeResultLine({ is_error: true, result: 'API Error: 500' })).toStrictEqual({
    type: 'result',
    subtype: 'success',
    is_error: true,
    result: 'API Error: 500',
    num_turns: 3,
    total_cost_usd: 0.012,
    modelUsage: {
      'model-a': {
        inputTokens: 1000,
        outputTokens: 50,
        cacheReadInputTokens: 4000,
        cacheCreationInputTokens: 200,
        costUSD: 0.012,
      },
    },
  });
});
