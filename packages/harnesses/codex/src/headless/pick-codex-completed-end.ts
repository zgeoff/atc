import { truncateToBytes } from '@atc/core';
import type { TurnEnd, TurnUsage } from '@atcx/contract';

export interface CodexEndContext {
  // The text of the turn's last agent message, or null when the agent wrote none.
  readonly message: string | null;

  // Null for a turn with no outputSchema; else whether an output fits the schema.
  readonly isOutputValid: ((output: unknown) => boolean) | null;
}

const RESULT_CAP_BYTES = 16_384;
const OUTPUT_CAP_BYTES = 1024 * 1024;

// Codex writes the structured output as the turn's last agent message.
export function pickCodexCompletedEnd(usage: TurnUsage, ctx: CodexEndContext): TurnEnd {
  const result = ctx.message ?? '';

  if (ctx.isOutputValid === null) {
    return {
      kind: 'result',
      result: truncateToBytes(result, RESULT_CAP_BYTES),
      output: null,
      usage,
    };
  }

  const output = parseJSON(ctx.message);

  if (!ctx.isOutputValid(output)) {
    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the last agent message is no JSON that matches the outputSchema',
      usage,
    };
  }

  if (Buffer.byteLength(result) > OUTPUT_CAP_BYTES) {
    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: 'the structured output is larger than 1 MiB',
      usage,
    };
  }

  return { kind: 'result', result: truncateToBytes(result, RESULT_CAP_BYTES), output, usage };
}

// Undefined for a missing or unparsable message, which the output check refuses.
function parseJSON(text: string | null): unknown {
  if (text === null) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(text);

    return parsed;
  } catch {
    return undefined;
  }
}
