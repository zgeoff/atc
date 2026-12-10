import { z } from 'zod';
import { TURN_END_SCHEMA } from './turn-end';
import type { TurnEnd } from './turn-end';

export const TURN_STATES = ['running', 'queued', 'ended'] as const;

export type TurnState = (typeof TURN_STATES)[number];

// One prompt run to its end. A session numbers its turns from 1, the spawn's prompt first.
export interface Turn {
  readonly number: number;
  readonly state: TurnState;

  // null until the state is 'ended'
  readonly end: TurnEnd | null;
}

export const TURN_SCHEMA: z.ZodType<Turn> = z.object({
  number: z.number().int().positive(),
  state: z.enum(TURN_STATES),
  end: TURN_END_SCHEMA.nullable(),
});
