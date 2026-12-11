import { z } from 'zod';

export const FULL_TRANSCRIPT_BLOCK_SCHEMA = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('thinking'), text: z.string() }),
  z.object({
    type: z.literal('tool_use'),
    id: z.string(),
    name: z.string(),

    // The tool's whole input as JSON text, so an edit or a write keeps its content.
    input: z.string(),
  }),
  z.object({
    type: z.literal('tool_result'),
    toolUseID: z.string(),
    text: z.string(),
    isError: z.boolean(),
  }),

  // A part the read could not return: a log line too long, whose bytes are in the log export, or
  // an image.
  z.object({ type: z.literal('omitted'), bytes: z.number() }),
]);

export const FULL_TRANSCRIPT_ROW_SCHEMA = z.object({
  // 'main' for the session's own conversation, else the id of the subagent that spoke.
  thread: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  at: z.number().nullable(),
  blocks: z.array(FULL_TRANSCRIPT_BLOCK_SCHEMA).readonly(),

  // True when a block was cut to keep the row within a protocol line, or when the row is an answer
  // that a lost turn cut off before it ended.
  truncated: z.boolean(),
});

export type FullTranscriptRow = Readonly<z.output<typeof FULL_TRANSCRIPT_ROW_SCHEMA>>;
