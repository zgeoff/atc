import type { ModelUsage, SDKResultError, SDKResultSuccess } from '@anthropic-ai/claude-agent-sdk';
import { truncateToBytes } from '@atc/core';
import type { TurnEnd, TurnUsage } from '@atcx/contract';
import { buildResultTotals } from './build-result-totals';
import { buildTurnUsage } from './build-turn-usage';
import { pickFailureReason } from './pick-failure-reason';

type ResultModelUsage = Pick<
  ModelUsage,
  'inputTokens' | 'outputTokens' | 'cacheReadInputTokens' | 'cacheCreationInputTokens' | 'costUSD'
>;

interface ResultTotals {
  readonly modelUsage: Readonly<Record<string, ResultModelUsage>>;
}

export type ClaudeResultLine =
  | (Pick<
      SDKResultSuccess,
      'type' | 'subtype' | 'is_error' | 'result' | 'num_turns' | 'total_cost_usd'
    > &
      ResultTotals & { readonly structured_output?: unknown })
  | (Pick<
      SDKResultError,
      'type' | 'subtype' | 'is_error' | 'errors' | 'num_turns' | 'total_cost_usd'
    > &
      ResultTotals);

export interface ResultEndContext {
  readonly priorTotals: TurnUsage | undefined;
  readonly isUsageLimitSeen: boolean;
  readonly usageLimitPrefixes: readonly string[];
}

const RESULT_CAP_BYTES = 16_384;
const OUTPUT_CAP_BYTES = 1024 * 1024;

export function pickResultEnd(line: ClaudeResultLine, ctx: ResultEndContext): TurnEnd {
  const usage = buildTurnUsage(buildResultTotals(line), ctx.priorTotals);

  if (line.subtype !== 'success') {
    const errors = line.errors.join('; ');
    const detail = errors === '' ? line.subtype : `${line.subtype}: ${errors}`;

    // The other error subtypes name a cause of their own, such as max turns, so a rejected rate
    // limit event earlier in the turn makes only an error during execution a usage limit.
    const reason = pickFailureReason(
      errors,
      line.subtype === 'error_during_execution' && ctx.isUsageLimitSeen,
      ctx.usageLimitPrefixes,
    );

    return { kind: 'failed', reason, detail, usage };
  }

  if (line.is_error) {
    return {
      kind: 'failed',
      reason: pickFailureReason(line.result, ctx.isUsageLimitSeen, ctx.usageLimitPrefixes),
      detail: line.result,
      usage,
    };
  }

  const output = line.structured_output ?? null;

  if (Buffer.byteLength(JSON.stringify(output)) > OUTPUT_CAP_BYTES) {
    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the structured output is larger than 1 MiB',
      usage,
    };
  }

  return { kind: 'result', result: truncateToBytes(line.result, RESULT_CAP_BYTES), output, usage };
}
