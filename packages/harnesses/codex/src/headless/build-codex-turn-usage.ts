import type { TurnUsage } from '@atcx/contract';
import type { CodexUsage } from './parse-codex-stream-line';

export interface CodexTurnUsage {
  readonly usage: TurnUsage;

  // The thread's running totals after the turn, which the next turn subtracts.
  readonly totals: TurnUsage;
}

const TOKEN_FIELDS = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
] as const;

// Codex reports the thread's totals at each turn's end, so a turn's usage is those minus the prior
// totals; totals below the prior ones belong to another thread and count whole. Codex's input
// tokens include the cached ones.
export function buildCodexTurnUsage(
  reported: CodexUsage,
  priorTotals: TurnUsage | undefined,
): CodexTurnUsage {
  const totals: TurnUsage = {
    inputTokens: reported.input_tokens - reported.cached_input_tokens,
    outputTokens: reported.output_tokens,
    cacheReadTokens: reported.cached_input_tokens,
    cacheWriteTokens: reported.cache_write_input_tokens,
    costUsd: null,
    turns: null,
    durationMs: 0,
    models: {},
  };

  const isCounted =
    priorTotals !== undefined && TOKEN_FIELDS.every((field) => totals[field] >= priorTotals[field]);

  if (!isCounted) {
    return { usage: totals, totals };
  }

  return {
    usage: {
      ...totals,
      inputTokens: totals.inputTokens - priorTotals.inputTokens,
      outputTokens: totals.outputTokens - priorTotals.outputTokens,
      cacheReadTokens: totals.cacheReadTokens - priorTotals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens - priorTotals.cacheWriteTokens,
    },
    totals,
  };
}
