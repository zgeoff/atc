import type { TurnFailure } from '@atcx/contract';
import { isUsageLimitText } from './is-usage-limit-text';

export function pickFailureReason(
  text: string,
  isUsageLimitSeen: boolean,
  usageLimitPrefixes: readonly string[],
): Extract<TurnFailure, 'agent_error' | 'usage_limit'> {
  return isUsageLimitSeen || isUsageLimitText(text, usageLimitPrefixes)
    ? 'usage_limit'
    : 'agent_error';
}
