import { z } from 'zod';

const FULL_STATE = z.object({ kind: z.literal('full'), offsets: z.record(z.string(), z.number()) });

const EXPORT_STATE = z.object({
  kind: z.literal('export'),
  snapshot: z.string(),
  offset: z.number(),
});

export const LOG_CURSOR_PAYLOAD_SCHEMA = z.object({
  session: z.string(),
  caller: z.string(),
  state: z.discriminatedUnion('kind', [FULL_STATE, EXPORT_STATE]),
});

export type LogCursorPayload = z.output<typeof LOG_CURSOR_PAYLOAD_SCHEMA>;
