import { z } from 'zod';

const ThreadStartedLineSchema = z.object({
  type: z.literal('thread.started'),
  thread_id: z.string(),
});

const AgentMessageItemSchema = z.object({ type: z.literal('agent_message'), text: z.string() });

const AgentMessageLineSchema = z.object({
  type: z.literal('item.completed'),
  item: AgentMessageItemSchema,
});

const CommandItemSchema = z.object({ type: z.literal('command_execution'), command: z.string() });

const CommandLineSchema = z.object({
  type: z.literal('item.completed'),
  item: CommandItemSchema,
});

const UsageSchema = z.object({
  input_tokens: z.number(),
  cached_input_tokens: z.number(),
  cache_write_input_tokens: z.number().default(0),
  output_tokens: z.number(),
});

const TurnCompletedLineSchema = z.object({
  type: z.literal('turn.completed'),
  usage: UsageSchema,
});

const TurnErrorSchema = z.object({ message: z.string() });

const TurnFailedLineSchema = z.object({
  type: z.literal('turn.failed'),
  error: TurnErrorSchema,
});

const StreamLineSchema = z.union([
  ThreadStartedLineSchema,
  AgentMessageLineSchema,
  CommandLineSchema,
  TurnCompletedLineSchema,
  TurnFailedLineSchema,
]);

export type CodexStreamLine = z.infer<typeof StreamLineSchema>;

export type CodexUsage = z.infer<typeof UsageSchema>;

// A line of `codex exec --json`, or null for a line the turn reader skips, such as a started item,
// a reconnect notice or a line that is not JSON.
export function parseCodexStreamLine(line: string): CodexStreamLine | null {
  let raw: unknown;

  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }

  const parsed = StreamLineSchema.safeParse(raw);

  return parsed.success ? parsed.data : null;
}
