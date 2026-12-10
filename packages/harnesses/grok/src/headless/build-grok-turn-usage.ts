import type { TurnUsage } from '@atcx/contract';
import type { GrokResultLine } from './parse-grok-stream-line';

// The daemon times each turn and replaces every duration this reports.
const UNTIMED_MS = 0;

// A Grok result covers one run, which is one turn, so its totals are the turn's own usage.
export function buildGrokTurnUsage(line: GrokResultLine): TurnUsage {
  const models = Object.entries(line.modelUsage).map(
    ([model, usage]) =>
      [
        model,
        {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadInputTokens,
          cacheWriteTokens: usage.cacheCreationInputTokens,
          costUsd: pickCost(usage.costUSD),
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
    costUsd: pickCost(line.total_cost_usd),
    turns: line.num_turns,
    durationMs: UNTIMED_MS,
    models: Object.fromEntries(models),
  };
}

// Grok writes a cost of 0 when it knows none, so 0 never means free.
function pickCost(costUSD: number): number | null {
  return costUSD === 0 ? null : costUSD;
}

type TokenField = 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens';

function sumField(models: readonly (readonly [string, TurnUsage])[], field: TokenField): number {
  return models.reduce((sum, [, usage]) => sum + usage[field], 0);
}
