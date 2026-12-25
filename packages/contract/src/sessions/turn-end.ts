import { z } from 'zod';

export const TURN_FAILURES = [
  'agent_error',
  'usage_limit',
  'no_result',
  'stopped',
  'process_lost',

  // The turn's host could not start it, so no agent ran.
  'host_unavailable',
] as const;

export type TurnFailure = (typeof TURN_FAILURES)[number];

export interface TurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;

  // The harness's list price for the tokens, never a charge; null when the harness reports none.
  readonly costUsd: number | null;

  // The agent's model rounds in this turn; null when the harness reports none.
  readonly turns: number | null;

  // The turn's run, from its start to its end, timed by the daemon.
  readonly durationMs: number;

  // Per model; empty when the harness gives no split.
  readonly models: Readonly<Record<string, TurnUsage>>;
}

// A terminal turn ends 'done': the agent stopped and waits, with no result or usage.
export type TurnEnd =
  | { readonly kind: 'done' }
  | {
      readonly kind: 'result';
      readonly result: string;
      readonly output: unknown;
      readonly usage: TurnUsage;
    }
  | {
      readonly kind: 'failed';
      readonly reason: TurnFailure;
      readonly detail: string;
      readonly usage: TurnUsage | null;
    };

export const TURN_USAGE_SCHEMA: z.ZodType<TurnUsage> = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
  turns: z.number().int().nonnegative().nullable(),
  durationMs: z.number().nonnegative(),
  get models() {
    return z.record(z.string(), TURN_USAGE_SCHEMA);
  },
});

export const TURN_END_SCHEMA: z.ZodType<TurnEnd> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('done') }),
  z.object({
    kind: z.literal('result'),
    result: z.string(),
    output: z.unknown(),
    usage: TURN_USAGE_SCHEMA,
  }),
  z.object({
    kind: z.literal('failed'),
    reason: z.enum(TURN_FAILURES),
    detail: z.string(),
    usage: TURN_USAGE_SCHEMA.nullable(),
  }),
]);
