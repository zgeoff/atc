import type { Options, SDKMessage, SDKRateLimitEvent } from '@anthropic-ai/claude-agent-sdk';
import { isCompiledBinary } from '@atc/config/host';
import { truncateSummary } from '@atc/core';
import type { HeadlessRunEvents, HeadlessRunHandle } from '@atc/plugin-api';
import type { TurnEnd, TurnUsage } from '@atcx/contract';
import { buildClaudeQueryOptions } from './build-claude-query-options';
import type { ClaudeHeadlessRunRequest } from './build-claude-query-options';
import { buildResultTotals } from './build-result-totals';
import { isEmptyUsage } from './is-empty-usage';
import { isUsageLimitEvent } from './is-usage-limit-event';
import { pickFailureReason } from './pick-failure-reason';
import { pickResultEnd } from './pick-result-end';
import type { ClaudeResultLine } from './pick-result-end';
import { renderSDKMessage } from './render-sdk-message';
import type { RenderableSDKMessage } from './render-sdk-message';

export type ClaudeStreamMessage =
  | Extract<RenderableSDKMessage, { type: 'assistant' }>
  | ClaudeResultLine
  | Pick<SDKRateLimitEvent, 'type' | 'rate_limit_info'>
  | Pick<Exclude<SDKMessage, { type: 'assistant' | 'result' | 'rate_limit_event' }>, 'type'>;

interface ClaudeQueryParams {
  readonly prompt: string;
  readonly options: Options;
}

export interface ClaudeSDK {
  readonly query: (params: ClaudeQueryParams) => AsyncIterable<ClaudeStreamMessage>;

  readonly USAGE_LIMIT_ERROR_PREFIXES: readonly string[];
}

const RESET_TOTALS: TurnUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  turns: 0,
  durationMs: 0,
  models: {},
};

export function startClaudeHeadlessRun(
  opts: ClaudeHeadlessRunRequest,
  events: HeadlessRunEvents,
  loadSDK: () => Promise<ClaudeSDK> = loadClaudeSDK,
): HeadlessRunHandle {
  const controller = new AbortController();

  let ended = false;

  // A /clear or another conversation reset during the turn starts the running totals again, so
  // zeroed totals become the next turn's prior totals even when no result reports new ones.
  let isReset = false;

  const endTurn = (end: TurnEnd, totals?: TurnUsage): void => {
    if (ended) {
      return;
    }

    ended = true;

    events.onEnd(end, totals ?? (isReset ? RESET_TOTALS : undefined));
  };

  void (async () => {
    let stderrTail = '';

    // Each limit type reports on its own, so a later event of one type leaves another's rejection.
    const rejectedLimits = new Set<string>();

    let usageLimitPrefixes: readonly string[] = [];
    let priorTotals = opts.priorTotals;

    try {
      const sdk = await loadSDK();

      usageLimitPrefixes = sdk.USAGE_LIMIT_ERROR_PREFIXES;

      if (ended) {
        return;
      }

      const stream = sdk.query({
        prompt: opts.prompt,
        options: {
          ...buildClaudeQueryOptions(opts, isCompiledBinary()),
          abortController: controller,
          stderr: (data: string) => {
            stderrTail = `${stderrTail}${data}`.slice(-2000);
          },
        },
      });

      for await (const message of stream) {
        if (ended) {
          break;
        }

        const rendered = renderSDKMessage(message);

        if (rendered !== null) {
          events.onOutput(`${rendered}\r\n`);
        }

        if (message.type === 'rate_limit_event') {
          const limitType = message.rate_limit_info.rateLimitType ?? '';

          if (isUsageLimitEvent(message.rate_limit_info)) {
            rejectedLimits.add(limitType);
          } else {
            rejectedLimits.delete(limitType);
          }
        }

        if (message.type === 'conversation_reset') {
          priorTotals = undefined;
          isReset = true;
        }

        if (message.type !== 'result') {
          continue;
        }

        if (message.is_error && stderrTail.trim() !== '') {
          events.onOutput(`headless stderr: ${stderrTail.trim()}\r\n`);
        }

        const totals = buildResultTotals(message);

        // A crashed run reports zeroed totals, which say nothing of the session's running totals,
        // unless a reset zeroed them.
        const keptTotals = isEmptyUsage(totals) && !isReset ? undefined : totals;

        endTurn(
          pickResultEnd(message, {
            priorTotals,
            isUsageLimitSeen: rejectedLimits.size > 0,
            usageLimitPrefixes,
          }),
          keptTotals,
        );

        break;
      }

      const stderr = stderrTail.trim();

      endTurn({
        kind: 'failed',
        reason: rejectedLimits.size > 0 ? 'usage_limit' : 'no_result',
        detail:
          stderr === ''
            ? 'the stream ended with no result'
            : `the stream ended with no result: ${truncateSummary(stderr)}`,
        usage: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (ended) {
        if (!controller.signal.aborted) {
          events.onOutput(`headless run: ignored an error after the turn ended: ${message}\r\n`);
        }

        return;
      }

      events.onOutput(`headless run failed: ${message}\r\n`);

      endTurn({
        kind: 'failed',
        reason: pickFailureReason(message, rejectedLimits.size > 0, usageLimitPrefixes),
        detail: `headless run failed: ${truncateSummary(message)}`,
        usage: null,
      });
    }
  })();

  return {
    stop() {
      endTurn({ kind: 'failed', reason: 'stopped', detail: 'the turn was stopped', usage: null });

      controller.abort();
    },
  };
}

// The SDK loads only when a turn starts, so the daemon's start-up never pays for it.
function loadClaudeSDK(): Promise<ClaudeSDK> {
  return import('@anthropic-ai/claude-agent-sdk');
}
