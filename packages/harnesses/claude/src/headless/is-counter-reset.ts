import type { TurnUsage } from '@atcx/contract';

const TOKEN_FIELDS = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
] as const;

export type TokenField = (typeof TOKEN_FIELDS)[number];

// Whether a conversation's running totals restarted since the earlier totals.
export function isCounterReset(totals: TurnUsage, earlier: TurnUsage): boolean {
  // The token counts are integers, so only a reset lowers one. A float cost can dip by rounding.
  return Object.entries(earlier.models).some(([model, earlierUsage]) => {
    const used = Object.hasOwn(totals.models, model) ? totals.models[model] : undefined;

    return TOKEN_FIELDS.some((field) => (used?.[field] ?? 0) < earlierUsage[field]);
  });
}
