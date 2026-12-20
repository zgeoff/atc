import type { TurnUsage } from '@atcx/contract';

// The usage of several stretches of one turn, such as the conversations on each side of a reset.
export function buildSummedUsage(first: TurnUsage, second: TurnUsage): TurnUsage {
  return {
    inputTokens: first.inputTokens + second.inputTokens,
    outputTokens: first.outputTokens + second.outputTokens,
    cacheReadTokens: first.cacheReadTokens + second.cacheReadTokens,
    cacheWriteTokens: first.cacheWriteTokens + second.cacheWriteTokens,
    costUsd: sumNullable(first.costUsd, second.costUsd, roundCost),
    turns: sumNullable(first.turns, second.turns, (turns) => turns),
    durationMs: first.durationMs + second.durationMs,
    models: {
      ...first.models,
      ...Object.fromEntries(
        Object.entries(second.models).map(([model, usage]) => {
          const earlier = first.models[model];

          return [model, earlier === undefined ? usage : buildSummedUsage(earlier, usage)];
        }),
      ),
    },
  };
}

function sumNullable(
  first: number | null,
  second: number | null,
  round: (sum: number) => number,
): number | null {
  if (first === null && second === null) {
    return null;
  }

  return round((first ?? 0) + (second ?? 0));
}

// Adding floats leaves noise such as 0.30000000000000004 in a dollar figure.
function roundCost(costUsd: number): number {
  return Math.round(costUsd * 1e9) / 1e9;
}
