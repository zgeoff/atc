import type { TurnUsage } from '@atcx/contract';

export function isEmptyUsage(usage: TurnUsage): boolean {
  return (
    usage.inputTokens === 0 &&
    usage.outputTokens === 0 &&
    usage.cacheReadTokens === 0 &&
    usage.cacheWriteTokens === 0 &&
    usage.costUsd === 0
  );
}
