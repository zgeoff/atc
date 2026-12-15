import { truncateToBytes } from '@atc/core';
import type { TurnEnd, TurnUsage } from '@atcx/contract';
import type { SettledSubmissionRecord } from '@earendil-works/pi-durable';
import { OUTCOME_TOOL_NAME } from '../constants';

const RESULT_CAP_BYTES = 16_384;
const OUTPUT_CAP_BYTES = 1024 * 1024;

interface SettledTurn {
  readonly settled: SettledSubmissionRecord;

  // The text of the answer entry of a submission that settled done.
  readonly answerText: string;

  // What the outcome tool took; null when the run never called it.
  readonly outcome: { readonly value: unknown } | null;
  readonly takesOutcome: boolean;
  readonly usage: TurnUsage;

  // The largest structured output the turn may report; the default is 1 MiB.
  readonly outputCapBytes?: number;
}

export function pickPiTurnEnd(turn: SettledTurn): TurnEnd {
  const settled = turn.settled;

  if (settled.status === 'unanswered') {
    const detail = settled.detail === undefined ? '' : `: ${formatDetail(settled.detail)}`;

    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: `${settled.reason}${detail}`,
      usage: turn.usage,
    };
  }

  if (turn.takesOutcome && turn.outcome === null) {
    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: `the run answered without calling ${OUTCOME_TOOL_NAME}`,
      usage: turn.usage,
    };
  }

  const output = turn.outcome?.value ?? null;
  const outputCap = turn.outputCapBytes ?? OUTPUT_CAP_BYTES;

  if (Buffer.byteLength(JSON.stringify(output)) > outputCap) {
    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: `the structured output is larger than ${describeCap(outputCap)}`,
      usage: turn.usage,
    };
  }

  return {
    kind: 'result',
    result: truncateToBytes(turn.answerText, RESULT_CAP_BYTES),
    output,
    usage: turn.usage,
  };
}

function formatDetail(detail: unknown): string {
  return typeof detail === 'string' ? detail : JSON.stringify(detail);
}

function describeCap(bytes: number): string {
  return bytes === OUTPUT_CAP_BYTES ? '1 MiB' : `${String(bytes)} bytes`;
}
