import type { TurnReader, TurnReading, TurnRequest } from '@atc/plugin-api';
import { buildOutputCheck } from '@atc/plugin-api';
import type { TurnUsage } from '@atcx/contract';
import { toAgentSessionID } from '@atcx/contract';
import { match } from 'ts-pattern';
import { buildResultTotals } from './build-result-totals';
import { buildSummedUsage } from './build-summed-usage';
import { buildTurnUsage } from './build-turn-usage';
import { isCounterReset } from './is-counter-reset';
import { isEmptyUsage } from './is-empty-usage';
import { isUsageLimitEvent } from './is-usage-limit-event';
import { parseClaudeStreamLine } from './parse-claude-stream-line';
import { pickResultEnd } from './pick-result-end';
import { renderClaudeStreamLine } from './render-claude-stream-line';
import { USAGE_LIMIT_ERROR_PREFIXES } from './usage-limit-error-prefixes';

export function createClaudeTurnReader(
  request: Pick<TurnRequest, 'priorTotals' | 'outputSchema'>,
): TurnReader {
  const isOutputValid = buildOutputCheck(request.outputSchema);

  // Each limit type reports on its own, so a later event of one type leaves another's rejection.
  const rejectedLimits = new Set<string>();

  let priorTotals: TurnUsage | undefined = request.priorTotals;

  // A /clear or another conversation reset during the turn starts the running totals again, until
  // a result reports the new conversation's totals.
  let isReset = false;

  // A process can write several results, such as when a background task wakes the agent after its
  // first one. Each result's totals cover the whole conversation, so the turn's usage is that of
  // the conversations a reset closed plus the latest result's usage in the current one.
  let closedUsage: TurnUsage | null = null;
  let currentUsage: TurnUsage | null = null;
  let currentTotals: TurnUsage | null = null;

  const startConversation = (): void => {
    priorTotals = undefined;
    isReset = true;
    closedUsage = sumUsage(closedUsage, currentUsage);
    currentUsage = null;
    currentTotals = null;
  };

  return {
    readLine: (text) => {
      const line = parseClaudeStreamLine(text);

      if (line === null) {
        return [];
      }

      const rendered = renderClaudeStreamLine(line);

      const output: TurnReading[] =
        rendered === null ? [] : [{ kind: 'output', text: `${rendered}\r\n` }];

      return match(line)
        .with({ type: 'system' }, (init): TurnReading[] => [
          { kind: 'started', agentSessionID: toAgentSessionID(init.session_id) },
        ])
        .with({ type: 'assistant' }, () => output)
        .with({ type: 'rate_limit_event' }, (event) => {
          const limitType = event.rate_limit_info.rateLimitType ?? '';

          if (isUsageLimitEvent(event.rate_limit_info)) {
            rejectedLimits.add(limitType);
          } else {
            rejectedLimits.delete(limitType);
          }

          return [];
        })
        .with({ type: 'conversation_reset' }, (): TurnReading[] => {
          startConversation();

          return [{ kind: 'reset' }];
        })
        .with({ type: 'result' }, (result): TurnReading[] => {
          const totals = buildResultTotals(result);
          const isEmpty = isEmptyUsage(totals);

          // A conversation can restart with no reset line, and only its lower counters show it.
          if (!isEmpty && currentTotals !== null && isCounterReset(totals, currentTotals)) {
            startConversation();
          }

          const resultUsage = buildTurnUsage(totals, priorTotals);

          if (!isEmpty) {
            currentUsage = resultUsage;
            currentTotals = totals;
          }

          const end = pickResultEnd(result, {
            usage: sumUsage(closedUsage, currentUsage) ?? resultUsage,
            isOutputValid,
            isUsageLimitSeen: rejectedLimits.size > 0,
            usageLimitPrefixes: USAGE_LIMIT_ERROR_PREFIXES,
          });

          // A crashed run reports zeroed totals, which say nothing of the session's running
          // totals, unless a reset zeroed them.
          const isKept = !isEmpty || isReset;

          if (!isEmpty) {
            isReset = false;
          }

          return [...output, { kind: 'end', end, ...(isKept ? { totals } : {}) }];
        })
        .exhaustive();
    },

    // Claude can exit after a rejected rate limit event without writing a result.
    readExit: () =>
      rejectedLimits.size === 0
        ? null
        : {
            kind: 'failed',
            reason: 'usage_limit',
            detail: 'the stream ended with no result after a rejected rate limit event',
            usage: null,
          },
  };
}

function sumUsage(first: TurnUsage | null, second: TurnUsage | null): TurnUsage | null {
  if (first === null || second === null) {
    return first ?? second;
  }

  return buildSummedUsage(first, second);
}
