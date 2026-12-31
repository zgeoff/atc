import { z } from 'zod';

export const HELLO_RESULT_SCHEMA = z.object({
  daemon: z.string(),
  daemonID: z.string(),

  // The daemon's contract major. A daemon of 9.x or an early 10.0.0 candidate sends none, and the
  // first number of its version is its contract major.
  major: z.number().int().optional(),
  limits: z.object({ maxLine: z.number(), maxChunk: z.number() }),
  idempotency: z.object({ completedRetentionMs: z.number() }),
  lastUsedAgent: z.string(),
  peerSession: z.string().nullable(),

  // A daemon released before features existed sends none.
  features: z.array(z.string()).readonly().default([]),
});

export type HelloResult = z.output<typeof HELLO_RESULT_SCHEMA>;
