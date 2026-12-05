import type { FullTranscriptRow } from '@atcx/contract';
import { z } from 'zod';

const CONTENT_SCHEMA = z.union([z.string(), z.array(z.unknown())]);

const LINE_SCHEMA = z.object({
  type: z.enum(['user', 'assistant']),
  isSidechain: z.unknown().optional(),
  timestamp: z.unknown().optional(),
  message: z.object({ content: CONTENT_SCHEMA }),
});

export function parseClaudeFullLine(line: string, thread: string): FullTranscriptRow | null {
  let raw: unknown;

  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }

  const parsed = LINE_SCHEMA.safeParse(raw);

  // A sidechain line in the main log belongs to a subagent, whose own log holds it.
  if (!parsed.success || (thread === 'main' && parsed.data.isSidechain === true)) {
    return null;
  }

  const content = parsed.data.message.content;

  const blocks =
    typeof content === 'string'
      ? [{ type: 'text' as const, text: content }]
      : content.flatMap((block) => parseBlock(block));

  if (blocks.length === 0) {
    return null;
  }

  const timestamp = parsed.data.timestamp;
  const parsedAt = typeof timestamp === 'string' ? Date.parse(timestamp) : Number.NaN;

  return {
    thread,
    role: parsed.data.type,
    at: Number.isNaN(parsedAt) ? null : parsedAt,
    blocks,
    truncated: false,
  };
}

type Block = FullTranscriptRow['blocks'][number];

const TEXT_BLOCK = z.object({ type: z.literal('text'), text: z.string() });
const THINKING_BLOCK = z.object({ type: z.literal('thinking'), thinking: z.string() });

const TOOL_USE_BLOCK = z.object({
  type: z.enum(['tool_use', 'server_tool_use']),
  id: z.string().optional(),
  name: z.string(),
  input: z.unknown().optional(),
});

const TOOL_RESULT_BLOCK = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: z.unknown().optional(),
  is_error: z.boolean().optional(),
});

function parseBlock(block: unknown): Block[] {
  const text = TEXT_BLOCK.safeParse(block);

  if (text.success) {
    return text.data.text === '' ? [] : [{ type: 'text', text: text.data.text }];
  }

  const thinking = THINKING_BLOCK.safeParse(block);

  if (thinking.success) {
    return thinking.data.thinking === ''
      ? []
      : [{ type: 'thinking', text: thinking.data.thinking }];
  }

  const toolUse = TOOL_USE_BLOCK.safeParse(block);

  if (toolUse.success) {
    return [
      {
        type: 'tool_use',
        id: toolUse.data.id ?? '',
        name: toolUse.data.name,
        input: JSON.stringify(toolUse.data.input ?? {}),
      },
    ];
  }

  const toolResult = TOOL_RESULT_BLOCK.safeParse(block);

  if (toolResult.success) {
    return [
      {
        type: 'tool_result',
        toolUseID: toolResult.data.tool_use_id,
        text: formatResultContent(toolResult.data.content),
        isError: toolResult.data.is_error === true,
      },
    ];
  }

  return [];
}

const RESULT_PART = z.object({ type: z.literal('text'), text: z.string() });

function formatResultContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part: unknown) => {
        const text = RESULT_PART.safeParse(part);

        return text.success ? text.data.text : JSON.stringify(part);
      })
      .join('\n');
  }

  return content === undefined ? '' : JSON.stringify(content);
}
