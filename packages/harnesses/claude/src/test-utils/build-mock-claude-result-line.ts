import type { ClaudeResultLine } from '../headless/parse-claude-stream-line';

type ClaudeSuccessLine = Extract<ClaudeResultLine, { subtype: 'success' }>;

export function buildMockClaudeResultLine(
  overrides: Partial<ClaudeSuccessLine> = {},
): ClaudeSuccessLine {
  return {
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
    ...overrides,
  };
}
