import type { TurnReader, TurnReading, TurnRequest } from '@atc/plugin-api';
import { buildOutputCheck } from '@atc/plugin-api';
import { toAgentSessionID } from '@atcx/contract';
import { match } from 'ts-pattern';
import { buildCodexTurnUsage } from './build-codex-turn-usage';
import { parseCodexStreamLine } from './parse-codex-stream-line';
import { pickCodexCompletedEnd } from './pick-codex-completed-end';
import { pickCodexFailedEnd } from './pick-codex-failed-end';

export function createCodexTurnReader(
  request: Pick<TurnRequest, 'priorTotals' | 'outputSchema'>,
): TurnReader {
  const isOutputValid =
    request.outputSchema === undefined ? null : buildOutputCheck(request.outputSchema);

  let message: string | null = null;

  return {
    readLine: (text) => {
      const line = parseCodexStreamLine(text);

      if (line === null) {
        return [];
      }

      return match(line)
        .with({ type: 'thread.started' }, (started): TurnReading[] => [
          { kind: 'started', agentSessionID: toAgentSessionID(started.thread_id) },
        ])
        .with({ item: { type: 'agent_message' } }, (completed): TurnReading[] => {
          message = completed.item.text;

          return [{ kind: 'output', text: `${completed.item.text}\r\n` }];
        })
        .with({ item: { type: 'command_execution' } }, (completed): TurnReading[] => [
          { kind: 'output', text: `$ ${completed.item.command}\r\n` },
        ])
        .with({ type: 'turn.completed' }, (completed): TurnReading[] => {
          const counted = buildCodexTurnUsage(completed.usage, request.priorTotals);
          const end = pickCodexCompletedEnd(counted.usage, { message, isOutputValid });

          return [{ kind: 'end', end, totals: counted.totals }];
        })
        .with({ type: 'turn.failed' }, (failed): TurnReading[] => [
          { kind: 'end', end: pickCodexFailedEnd(failed.error.message) },
        ])
        .exhaustive();
    },

    // Codex ends each turn it starts with turn.completed or turn.failed, a usage limit included.
    readExit: () => null,
  };
}
