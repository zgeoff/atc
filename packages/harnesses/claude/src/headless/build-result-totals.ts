import type { TurnUsage } from '@atcx/contract';

interface ClaudeModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly costUSD: number;
}

export interface ClaudeResultTotals {
  readonly modelUsage: Readonly<Record<string, ClaudeModelUsage>>;
  readonly total_cost_usd: number;
  readonly num_turns: number;
}

// The daemon times each turn and replaces every duration this reports.
const UNTIMED_MS = 0;

// A Claude result carries the agent session's running totals, which cover every earlier turn.
export function buildResultTotals(line: ClaudeResultTotals): TurnUsage {
  const models = Object.entries(line.modelUsage).map(
    ([model, usage]) =>
      [
        model,
        {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadInputTokens,
          cacheWriteTokens: usage.cacheCreationInputTokens,
          costUsd: usage.costUSD,
          turns: null,
          durationMs: UNTIMED_MS,
          models: {},
        },
      ] as const,
  );

  return {
    inputTokens: sumField(models, 'inputTokens'),
    outputTokens: sumField(models, 'outputTokens'),
    cacheReadTokens: sumField(models, 'cacheReadTokens'),
    cacheWriteTokens: sumField(models, 'cacheWriteTokens'),
    costUsd: line.total_cost_usd,
    turns: line.num_turns,
    durationMs: UNTIMED_MS,
    models: Object.fromEntries(models),
  };
}

type TokenField = 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens';

function sumField(models: readonly (readonly [string, TurnUsage])[], field: TokenField): number {
  return models.reduce((sum, [, usage]) => sum + usage[field], 0);
}
