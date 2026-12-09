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

// A resumed Claude session's result carries the totals of every earlier turn, so the turn's own
// usage is the result's totals minus the totals of the session's previous result.
export function buildTurnUsage(
  totals: ClaudeResultTotals,
  priorTotals: TurnUsage | undefined,
): TurnUsage {
  const models = Object.entries(totals.modelUsage).map(([model, usage]) => {
    const prior = priorTotals?.models[model];

    return [
      model,
      {
        inputTokens: subtractCount(usage.inputTokens, prior?.inputTokens),
        outputTokens: subtractCount(usage.outputTokens, prior?.outputTokens),
        cacheReadTokens: subtractCount(usage.cacheReadInputTokens, prior?.cacheReadTokens),
        cacheWriteTokens: subtractCount(usage.cacheCreationInputTokens, prior?.cacheWriteTokens),
        costUsd: subtractCost(usage.costUSD, prior?.costUsd),
        turns: null,
        durationMs: UNTIMED_MS,
        models: {},
      },
    ] as const;
  });

  const used = models.filter(([, usage]) => !isEmptyUsage(usage));

  return {
    inputTokens: sumField(used, 'inputTokens'),
    outputTokens: sumField(used, 'outputTokens'),
    cacheReadTokens: sumField(used, 'cacheReadTokens'),
    cacheWriteTokens: sumField(used, 'cacheWriteTokens'),
    costUsd: subtractCost(totals.total_cost_usd, priorTotals?.costUsd),
    turns: totals.num_turns,
    durationMs: UNTIMED_MS,
    models: Object.fromEntries(used),
  };
}

// A crashed run may report zeroed totals, so a difference never goes below zero.
function subtractCount(total: number, prior: number | undefined): number {
  return Math.max(0, total - (prior ?? 0));
}

// Subtracting floats leaves noise such as 0.30000000000000004 in a dollar figure.
function subtractCost(total: number, prior: number | null | undefined): number {
  return Math.round(Math.max(0, total - (prior ?? 0)) * 1e9) / 1e9;
}

function isEmptyUsage(usage: TurnUsage): boolean {
  return (
    usage.inputTokens === 0 &&
    usage.outputTokens === 0 &&
    usage.cacheReadTokens === 0 &&
    usage.cacheWriteTokens === 0 &&
    usage.costUsd === 0
  );
}

type TokenField = 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens';

function sumField(models: readonly (readonly [string, TurnUsage])[], field: TokenField): number {
  return models.reduce((sum, [, usage]) => sum + usage[field], 0);
}
