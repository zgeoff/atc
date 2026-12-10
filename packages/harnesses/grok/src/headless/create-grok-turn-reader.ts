import type { TurnReader, TurnReading, TurnRequest } from '@atc/plugin-api';
import { toAgentSessionID } from '@atcx/contract';
import { match } from 'ts-pattern';
import { buildOutputCheck } from './build-output-check';
import { parseGrokStreamLine } from './parse-grok-stream-line';
import { pickGrokResultEnd } from './pick-grok-result-end';
import { renderGrokStreamLine } from './render-grok-stream-line';

// A Grok result covers only its own run, so the reader reports no running totals and subtracts
// none.
export function createGrokTurnReader(request: Pick<TurnRequest, 'outputSchema'>): TurnReader {
  const isOutputValid = buildOutputCheck(request.outputSchema);

  return {
    readLine: (text) => {
      const line = parseGrokStreamLine(text);

      if (line === null) {
        return [];
      }

      const rendered = renderGrokStreamLine(line);

      const output: TurnReading[] =
        rendered === null ? [] : [{ kind: 'output', text: `${rendered}\r\n` }];

      // Grok writes an empty session id when the run fails before its session starts.
      return match(line)
        .with({ type: 'system' }, (init): TurnReading[] =>
          init.session_id === ''
            ? []
            : [{ kind: 'started', agentSessionID: toAgentSessionID(init.session_id) }],
        )
        .with({ type: 'assistant' }, () => output)
        .with({ type: 'result' }, (result): TurnReading[] => [
          ...output,
          { kind: 'end', end: pickGrokResultEnd(result, isOutputValid) },
        ])
        .exhaustive();
    },

    readExit: () => null,
  };
}
