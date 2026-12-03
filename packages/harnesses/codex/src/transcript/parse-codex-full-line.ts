import type { FullTranscriptRow } from '@atcx/contract';
import { z } from 'zod';

const LINE_SCHEMA = z.object({
  type: z.string(),
  timestamp: z.unknown().optional(),
  payload: z.record(z.string(), z.unknown()),
});

// Codex writes each item twice, as a response item and as an event, so only the response items
// become rows.
export function parseCodexFullLine(line: string, thread: string): FullTranscriptRow | null {
  let raw: unknown;

  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }

  const parsed = LINE_SCHEMA.safeParse(raw);

  if (!parsed.success || parsed.data.type !== 'response_item') {
    return null;
  }

  const found = parseItem(parsed.data.payload);

  if (found === null || found.blocks.length === 0) {
    return null;
  }

  const timestamp = parsed.data.timestamp;
  const parsedAt = typeof timestamp === 'string' ? Date.parse(timestamp) : Number.NaN;

  return {
    thread,
    role: found.role,
    at: Number.isNaN(parsedAt) ? null : parsedAt,
    blocks: found.blocks,
    truncated: false,
  };
}

type Block = FullTranscriptRow['blocks'][number];

const CONTENT_SCHEMA = z.union([z.array(z.unknown()), z.string()]);

const MESSAGE_SCHEMA = z.object({
  type: z.literal('message'),
  role: z.enum(['user', 'assistant']),
  content: CONTENT_SCHEMA,
});

const CALL_SCHEMA = z.object({
  type: z.enum(['function_call', 'custom_tool_call']),
  name: z.string(),
  call_id: z.string(),
  arguments: z.string().optional(),
  input: z.string().optional(),
});

const OUTPUT_SCHEMA = z.object({
  type: z.enum(['function_call_output', 'custom_tool_call_output']),
  call_id: z.string(),
  output: z.unknown().optional(),
});

const REASONING_SCHEMA = z.object({ type: z.literal('reasoning'), summary: z.array(z.unknown()) });

interface ParsedItem {
  readonly role: 'user' | 'assistant';
  readonly blocks: Block[];
}

function parseItem(payload: Record<string, unknown>): ParsedItem | null {
  const message = MESSAGE_SCHEMA.safeParse(payload);

  if (message.success) {
    return {
      role: message.data.role,
      blocks: collectText(message.data.content).map((text) => ({ type: 'text', text })),
    };
  }

  const call = CALL_SCHEMA.safeParse(payload);

  if (call.success) {
    return {
      role: 'assistant',
      blocks: [
        {
          type: 'tool_use',
          id: call.data.call_id,
          name: call.data.name,
          input: call.data.arguments ?? call.data.input ?? '',
        },
      ],
    };
  }

  const output = OUTPUT_SCHEMA.safeParse(payload);

  if (output.success) {
    const value = output.data.output;

    return {
      role: 'user',
      blocks: [
        {
          type: 'tool_result',
          toolUseID: output.data.call_id,
          text: typeof value === 'string' ? value : JSON.stringify(value ?? ''),
          isError: false,
        },
      ],
    };
  }

  const reasoning = REASONING_SCHEMA.safeParse(payload);

  if (reasoning.success) {
    return {
      role: 'assistant',
      blocks: collectText(reasoning.data.summary).map((text) => ({ type: 'thinking', text })),
    };
  }

  return null;
}

const PART_SCHEMA = z.object({ text: z.string() });

function collectText(content: unknown): string[] {
  if (typeof content === 'string') {
    return content === '' ? [] : [content];
  }

  if (!Array.isArray(content)) {
    return [];
  }

  return content.flatMap((part: unknown) => {
    const text = PART_SCHEMA.safeParse(part);

    return text.success && text.data.text !== '' ? [text.data.text] : [];
  });
}
