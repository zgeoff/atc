import { truncateToBytes } from '@atc/core';
import type { TurnEnd, TurnUsage } from '@atcx/contract';
import type { SettledSubmissionRecord } from '@earendil-works/pi-durable';
import { OUTCOME_TOOL_NAME } from '../constants';
import { describeOutputOverCap } from './describe-output-over-cap';

const RESULT_CAP_BYTES = 16_384;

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
  const overCap = describeOutputOverCap(output, turn.outputCapBytes);

  if (overCap !== null) {
    return {
      kind: 'failed',
      reason: 'agent_error',
      detail: overCap,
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
