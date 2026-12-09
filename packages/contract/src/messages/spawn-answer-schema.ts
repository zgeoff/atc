import { z } from 'zod';
import { SESSION_DESCRIPTOR_SCHEMA } from '../sessions/session-descriptor';

export const SPAWN_ANSWER_SCHEMA = z.object({
  session: SESSION_DESCRIPTOR_SCHEMA,
  warnings: z.array(z.string()).readonly().optional(),

  // the turn the spawn started, for a session whose adapter reports turns
  turn: z.number().optional(),
});
