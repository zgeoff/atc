import type { TurnUsage } from '@atcx/contract';
import { isEmptyUsage } from './is-empty-usage';

// A resumed Claude session's result carries the totals of every earlier turn, so the turn's own
// usage is the result's totals minus the totals of the session's previous result. A /clear resets
// the totals, so totals below the prior ones are the turn's usage whole.
export function buildTurnUsage(totals: TurnUsage, priorTotals: TurnUsage | undefined): TurnUsage {
  const prior =
    priorTotals === undefined || isCounterReset(totals, priorTotals) ? null : priorTotals;

  const models = Object.entries(totals.models).map(
    ([model, usage]) => [model, subtractUsage(usage, prior?.models[model])] as const,
  );

  const used = models.filter(([, usage]) => !isEmptyUsage(usage));

  return {
    inputTokens: sumField(used, 'inputTokens'),
    outputTokens: sumField(used, 'outputTokens'),
    cacheReadTokens: sumField(used, 'cacheReadTokens'),
    cacheWriteTokens: sumField(used, 'cacheWriteTokens'),
    costUsd: subtractCost(totals.costUsd, prior?.costUsd),
    turns: totals.turns,
    durationMs: totals.durationMs,
    models: Object.fromEntries(used),
  };
}

const TOKEN_FIELDS = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
] as const;

function isCounterReset(totals: TurnUsage, prior: TurnUsage): boolean {
  // The token counts are integers, so only a reset lowers one. A float cost can dip by rounding.
  return Object.entries(prior.models).some(([model, priorUsage]) =>
    TOKEN_FIELDS.some((field) => (totals.models[model]?.[field] ?? 0) < priorUsage[field]),
  );
}

function subtractUsage(usage: TurnUsage, prior: TurnUsage | undefined): TurnUsage {
  return {
    ...usage,
    inputTokens: usage.inputTokens - (prior?.inputTokens ?? 0),
    outputTokens: usage.outputTokens - (prior?.outputTokens ?? 0),
    cacheReadTokens: usage.cacheReadTokens - (prior?.cacheReadTokens ?? 0),
    cacheWriteTokens: usage.cacheWriteTokens - (prior?.cacheWriteTokens ?? 0),
    costUsd: subtractCost(usage.costUsd, prior?.costUsd),
  };
}

// Subtracting floats leaves noise such as 0.30000000000000004 in a dollar figure.
function subtractCost(total: number | null, prior: number | null | undefined): number | null {
  if (total === null) {
    return null;
  }

  return Math.round(Math.max(0, total - (prior ?? 0)) * 1e9) / 1e9;
}

type TokenField = (typeof TOKEN_FIELDS)[number];

function sumField(models: readonly (readonly [string, TurnUsage])[], field: TokenField): number {
  return models.reduce((sum, [, usage]) => sum + usage[field], 0);
}
