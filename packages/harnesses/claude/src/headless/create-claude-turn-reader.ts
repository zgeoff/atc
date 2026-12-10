import type { TurnReader, TurnReading, TurnRequest } from '@atc/plugin-api';
import type { TurnUsage } from '@atcx/contract';
import { toAgentSessionID } from '@atcx/contract';
import { match } from 'ts-pattern';
import { buildOutputCheck } from './build-output-check';
import { buildResultTotals } from './build-result-totals';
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

  // A /clear or another conversation reset during the turn starts the running totals again.
  let isReset = false;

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
          priorTotals = undefined;
          isReset = true;

          return [{ kind: 'reset' }];
        })
        .with({ type: 'result' }, (result): TurnReading[] => {
          const totals = buildResultTotals(result);

          const end = pickResultEnd(result, {
            priorTotals,
            isOutputValid,
            isUsageLimitSeen: rejectedLimits.size > 0,
            usageLimitPrefixes: USAGE_LIMIT_ERROR_PREFIXES,
          });

          // A crashed run reports zeroed totals, which say nothing of the session's running
          // totals, unless a reset zeroed them.
          const isKept = !isEmptyUsage(totals) || isReset;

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
