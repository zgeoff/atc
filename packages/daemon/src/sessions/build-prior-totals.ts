import type { TurnUsage } from '@atcx/contract';

// The runner reports a resumed turn's usage as the result's totals minus the prior totals, so the
// result's totals are the prior totals plus the turn's usage.
export function buildPriorTotals(prior: TurnUsage | undefined, usage: TurnUsage): TurnUsage {
  const modelNames = new Set([...Object.keys(prior?.models ?? {}), ...Object.keys(usage.models)]);

  return {
    ...addUsage(prior, usage),
    models: Object.fromEntries(
      [...modelNames].map((model) => [
        model,
        { ...addUsage(prior?.models[model], usage.models[model]), models: {} },
      ]),
    ),
  };
}

function addUsage(
  prior: TurnUsage | undefined,
  usage: TurnUsage | undefined,
): Omit<TurnUsage, 'models'> {
  return {
    inputTokens: (prior?.inputTokens ?? 0) + (usage?.inputTokens ?? 0),
    outputTokens: (prior?.outputTokens ?? 0) + (usage?.outputTokens ?? 0),
    cacheReadTokens: (prior?.cacheReadTokens ?? 0) + (usage?.cacheReadTokens ?? 0),
    cacheWriteTokens: (prior?.cacheWriteTokens ?? 0) + (usage?.cacheWriteTokens ?? 0),
    costUsd: addCost(prior?.costUsd ?? null, usage?.costUsd ?? null),
    turns: usage?.turns ?? prior?.turns ?? null,
    durationMs: usage?.durationMs ?? prior?.durationMs ?? 0,
  };
}

// Adding floats leaves noise such as 0.30000000000000004 in a dollar figure.
function addCost(prior: number | null, cost: number | null): number | null {
  if (prior === null && cost === null) {
    return null;
  }

  return Math.round(((prior ?? 0) + (cost ?? 0)) * 1e9) / 1e9;
}
