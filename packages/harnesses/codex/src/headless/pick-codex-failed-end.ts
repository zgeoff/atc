import type { TurnEnd } from '@atcx/contract';

// Codex 0.172.0 opens each of its usage limit messages with "You've hit your usage limit".
const USAGE_LIMIT_TEXT = /hit your usage limit/iu;

export function pickCodexFailedEnd(message: string): TurnEnd {
  return {
    kind: 'failed',
    reason: USAGE_LIMIT_TEXT.test(message) ? 'usage_limit' : 'agent_error',
    detail: message,
    usage: null,
  };
}
