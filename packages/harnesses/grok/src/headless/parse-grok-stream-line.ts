import { z } from 'zod';

// Grok leaves out a field it has no value for, such as a model row's cache writes.
const ModelUsageSchema = z.object({
  inputTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  cacheReadInputTokens: z.number().default(0),
  cacheCreationInputTokens: z.number().default(0),
  costUSD: z.number().default(0),
});

const ResultTotalsSchema = z.object({
  type: z.literal('result'),
  is_error: z.boolean(),
  num_turns: z.number(),
  total_cost_usd: z.number().default(0),
  modelUsage: z.record(z.string(), ModelUsageSchema).default({}),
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

const AssistantLineSchema = z.object({
  type: z.literal('assistant'),
  message: z.object({ content: z.array(ContentBlockSchema) }),
});

const StreamLineSchema = z.union([
  InitLineSchema,
  AssistantLineSchema,
  SuccessResultSchema,
  ErrorResultSchema,
]);

export type GrokStreamLine = z.infer<typeof StreamLineSchema>;

export type GrokResultLine = z.infer<typeof SuccessResultSchema | typeof ErrorResultSchema>;

// A line of `grok -p --output-format streaming-messages-json`, or null for a line the turn reader
// skips, such as a user message or a line that is not JSON.
export function parseGrokStreamLine(line: string): GrokStreamLine | null {
  let raw: unknown;

  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }

  const parsed = StreamLineSchema.safeParse(raw);

  return parsed.success ? parsed.data : null;
}
