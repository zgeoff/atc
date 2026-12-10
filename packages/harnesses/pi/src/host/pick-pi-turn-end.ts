import type { TurnEnd, TurnUsage } from '@atcx/contract';
import type { SettledSubmissionRecord } from '@earendil-works/pi-durable';
import { OUTCOME_TOOL_NAME } from '../constants';

interface SettledTurn {
  readonly settled: SettledSubmissionRecord;

  // The text of the answer entry of a submission that settled done.
  readonly answerText: string;

  // What the outcome tool took; null when the run never called it.
  readonly outcome: { readonly value: unknown } | null;
  readonly takesOutcome: boolean;
  readonly usage: TurnUsage;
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

  return {
    kind: 'result',
    result: turn.answerText,
    output: turn.outcome?.value ?? null,
    usage: turn.usage,
  };
}

function formatDetail(detail: unknown): string {
  return typeof detail === 'string' ? detail : JSON.stringify(detail);
}
