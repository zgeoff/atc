import { truncateDetail, truncateSummary } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnEnd } from '@atcx/contract';
import { match } from 'ts-pattern';

export function buildTurnEndEvent(end: TurnEnd): AdapterEvent {
  return match(end)
    .with({ kind: 'done' }, () => ({ kind: 'done' as const, detail: 'headless turn done' }))
    .with({ kind: 'result' }, (result) => ({
      kind: 'done' as const,
      detail: truncateDetail(result.result),
    }))
    .with({ kind: 'failed' }, (failed) => {
      const message = formatTurnFailure(failed.reason, failed.detail);

      return { kind: 'error' as const, message, detail: truncateDetail(message) };
    })
    .exhaustive();
}

function formatTurnFailure(reason: string, detail: string): string {
  return truncateSummary(`headless turn ${reason}: ${detail}`);
}
