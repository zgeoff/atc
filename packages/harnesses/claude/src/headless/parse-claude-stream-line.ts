import { z } from 'zod';

const ModelUsageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadInputTokens: z.number(),
  cacheCreationInputTokens: z.number(),
  costUSD: z.number(),
});

const ResultTotalsSchema = z.object({
  type: z.literal('result'),
  is_error: z.boolean(),
  num_turns: z.number(),
  total_cost_usd: z.number(),
  modelUsage: z.record(z.string(), ModelUsageSchema),
});

const SuccessResultSchema = ResultTotalsSchema.extend({
  subtype: z.literal('success'),
  result: z.string(),
  structured_output: z.unknown().optional(),
});

const ErrorResultSchema = ResultTotalsSchema.extend({
  subtype: z.string().refine((subtype) => subtype !== 'success'),
  errors: z.array(z.string()).default([]),
});

const ContentBlockSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool_use'), name: z.string(), input: z.unknown() }),
  z.object({ type: z.string() }),
]);

const InitLineSchema = z.object({
  type: z.literal('system'),
  subtype: z.literal('init'),
  session_id: z.string(),
});

const AssistantMessageSchema = z.object({ content: z.array(ContentBlockSchema) });

const AssistantLineSchema = z.object({
  type: z.literal('assistant'),
  message: AssistantMessageSchema,
});

const RateLimitInfoSchema = z.object({
  status: z.string(),
  overageStatus: z.string().optional(),
  rateLimitType: z.string().optional(),
});

const RateLimitLineSchema = z.object({
  type: z.literal('rate_limit_event'),
  rate_limit_info: RateLimitInfoSchema,
});

const ConversationResetLineSchema = z.object({ type: z.literal('conversation_reset') });

const StreamLineSchema = z.union([
  InitLineSchema,
  AssistantLineSchema,
  RateLimitLineSchema,
  ConversationResetLineSchema,
  SuccessResultSchema,
  ErrorResultSchema,
]);

export type ClaudeStreamLine = z.infer<typeof StreamLineSchema>;

export type ClaudeResultLine = z.infer<typeof SuccessResultSchema | typeof ErrorResultSchema>;

// A line of `claude -p --output-format stream-json`, or null for a line the turn reader skips,
// such as a user message or a line that is not JSON.
export function parseClaudeStreamLine(line: string): ClaudeStreamLine | null {
  let raw: unknown;

  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }

  const parsed = StreamLineSchema.safeParse(raw);

  return parsed.success ? parsed.data : null;
}
