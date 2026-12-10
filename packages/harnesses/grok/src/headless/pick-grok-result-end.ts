import { truncateToBytes } from '@atc/core';
import type { TurnEnd } from '@atcx/contract';
import { buildGrokTurnUsage } from './build-grok-turn-usage';
import type { GrokResultLine } from './parse-grok-stream-line';

const RESULT_CAP_BYTES = 16_384;
const OUTPUT_CAP_BYTES = 1024 * 1024;

// isOutputValid says whether a success result's structured output, or its absence, fits the
// turn's outputSchema.
export function pickGrokResultEnd(
  line: GrokResultLine,
  isOutputValid: (output: unknown) => boolean,
): TurnEnd {
  const usage = buildGrokTurnUsage(line);

  if ('errors' in line) {
    const errors = line.errors.join('; ');
    const detail = errors === '' ? line.subtype : `${line.subtype}: ${errors}`;

    return { kind: 'failed', reason: 'agent_error', detail, usage };
  }

  if (line.is_error) {
    return { kind: 'failed', reason: 'agent_error', detail: line.result, usage };
  }

  if (!isOutputValid(line.structured_output)) {
    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the result has no structured output that matches the outputSchema',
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
