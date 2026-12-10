import type { TurnUsage } from '@atcx/contract';

// The part of pi-ai's Usage a turn's usage reads, as pi.usage stores it per `provider/model`.
interface ModelUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: { readonly total: number };
}

export interface UsageTotals {
  readonly models: Readonly<Record<string, ModelUsage>>;
}

// pi.usage holds the conversation's totals, so a turn's usage is the difference across the turn.
// The daemon times the turn, so durationMs stays 0 here.
export function subtractUsage(after: UsageTotals, before: UsageTotals, turns: number): TurnUsage {
  const models = Object.fromEntries(
    Object.entries(after.models).flatMap(([model, used]) => {
      const difference = buildDifference(used, before.models[model]);

      return isEmptyUsage(difference) ? [] : [[model, difference]];
    }),
  );

  const perModel = Object.values(models);

  return {
    inputTokens: sumOf(perModel, (usage) => usage.inputTokens),
    outputTokens: sumOf(perModel, (usage) => usage.outputTokens),
    cacheReadTokens: sumOf(perModel, (usage) => usage.cacheReadTokens),
    cacheWriteTokens: sumOf(perModel, (usage) => usage.cacheWriteTokens),
    costUsd: sumOf(perModel, (usage) => usage.costUsd ?? 0),
    turns,
    durationMs: 0,
    models,
  };
}

function buildDifference(after: ModelUsage, before: ModelUsage | undefined): TurnUsage {
  return {
    inputTokens: after.input - (before?.input ?? 0),
    outputTokens: after.output - (before?.output ?? 0),
    cacheReadTokens: after.cacheRead - (before?.cacheRead ?? 0),
    cacheWriteTokens: after.cacheWrite - (before?.cacheWrite ?? 0),
    costUsd: after.cost.total - (before?.cost.total ?? 0),
    turns: null,
    durationMs: 0,
    models: {},
  };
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

function sumOf(usages: readonly TurnUsage[], read: (usage: TurnUsage) => number): number {
  return usages.reduce((sum, usage) => sum + read(usage), 0);
}
