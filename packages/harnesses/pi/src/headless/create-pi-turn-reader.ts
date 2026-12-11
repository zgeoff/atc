import type { TurnReader, TurnReading } from '@atc/plugin-api';
import { TURN_END_SCHEMA, toAgentSessionID } from '@atcx/contract';
import { match } from 'ts-pattern';
import { z } from 'zod';

const PI_TURN_LINE_SCHEMA = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('started'), conversation: z.string().min(1) }),
  z.object({ kind: z.literal('output'), text: z.string() }),
  z.object({ kind: z.literal('end'), end: TURN_END_SCHEMA }),
]);

// The host prints a turn's own usage, so the reader reports no running totals.
export function createPiTurnReader(): TurnReader {
  return {
    readLine: (text) => {
      const line = PI_TURN_LINE_SCHEMA.safeParse(parseJSON(text));

      if (!line.success) {
        return [];
      }

      return match(line.data)
        .returnType<TurnReading[]>()
        .with({ kind: 'started' }, (started) => [
          { kind: 'started', agentSessionID: toAgentSessionID(started.conversation) },
        ])
        .with({ kind: 'output' }, (output) => [
          { kind: 'output', text: output.text.replaceAll(/\r?\n/gu, '\r\n') },
        ])
        .with({ kind: 'end' }, (ended) => [{ kind: 'end', end: ended.end }])
        .exhaustive();
    },

    readExit: () => null,
  };
}

function parseJSON(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);

    return parsed;
  } catch {
    return null;
  }
}
