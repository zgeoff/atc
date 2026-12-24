import { z } from 'zod';

export const EJECT_ANSWER_SCHEMA = z.object({
  // the handoff turn, which the store holds; absent only from a daemon older than this field
  turn: z.number().optional(),
});
