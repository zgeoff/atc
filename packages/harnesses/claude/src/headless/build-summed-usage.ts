import type { TurnUsage } from '@atcx/contract';

// The usage of several stretches of one turn, such as the conversations on each side of a reset.
// A Claude result's turn count restarts with each run, not with each conversation, so the later
// stretch's count stands for the run, as it does with no reset, and a sum could count turns twice.
export function buildSummedUsage(first: TurnUsage, second: TurnUsage): TurnUsage {
  return {
    inputTokens: first.inputTokens + second.inputTokens,
    outputTokens: first.outputTokens + second.outputTokens,
    cacheReadTokens: first.cacheReadTokens + second.cacheReadTokens,
    cacheWriteTokens: first.cacheWriteTokens + second.cacheWriteTokens,
    costUsd: sumCost(first.costUsd, second.costUsd),
    turns: second.turns,
    durationMs: first.durationMs + second.durationMs,
    models: {
      ...first.models,
      ...Object.fromEntries(
        Object.entries(second.models).map(([model, usage]) => {
          const earlier = Object.hasOwn(first.models, model) ? first.models[model] : undefined;

          return [model, earlier === undefined ? usage : buildSummedUsage(earlier, usage)];
        }),
      ),
    },
  };
}

// Adding floats leaves noise such as 0.30000000000000004 in a dollar figure.
function sumCost(first: number | null, second: number | null): number | null {
  if (first === null && second === null) {
    return null;
  }

  return Math.round(((first ?? 0) + (second ?? 0)) * 1e9) / 1e9;
}
