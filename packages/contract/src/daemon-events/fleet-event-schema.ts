import { z } from 'zod';
import { RESTART_RESULT_SCHEMA } from '../hello/restart-result';
import { TURN_END_SCHEMA } from '../sessions/turn-end';

export const FLEET_EVENT_SCHEMA = z.object({
  cursor: z.string(),
  at: z.number(),
  session: z.string(),
  name: z.string().nullable(),
  kind: z.string(),
  detail: z.string().nullable(),
  message: z.string().optional(),
  label: z.string().optional(),
  result: RESTART_RESULT_SCHEMA.optional(),

  // set on a turn.ended event: the turn's number and its end
  turn: z.number().optional(),
  end: TURN_END_SCHEMA.optional(),

  // set on an event a gateway merged: the daemon that wrote it and that
  // daemon's own cursor of it, which stays the same when the merged cursor
  // changes with another daemon's place
  origin: z.object({ daemon: z.string(), incarnation: z.string(), cursor: z.string() }).optional(),
});
