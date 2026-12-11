import type { FullTranscriptRow } from '@atcx/contract';
import type { EntryRecord } from '@earendil-works/pi-durable';
import { AssistantEntry, ToolResultEntry, UserEntry } from '@earendil-works/pi-durable';
import { match } from 'ts-pattern';

type StoredEntry = Pick<EntryRecord, 'kind' | 'model'>;

// The rows of a pi conversation's entries: its prompts, answers and tool results. A reset or a
// compaction also carries a user message, so each entry is matched by its kind, never its role.
export function collectPiTranscriptRows(entries: readonly StoredEntry[]): FullTranscriptRow[] {
  return entries.flatMap((entry) => {
    const row = buildEntryRow(entry);

    return row === null ? [] : [row];
  });
}

type Block = FullTranscriptRow['blocks'][number];

function buildEntryRow(entry: StoredEntry): FullTranscriptRow | null {
  const message = entry.model?.[0];

  if (entry.kind === UserEntry.kind && message?.role === 'user') {
    const blocks: Block[] =
      typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : message.content.map((part) =>
            part.type === 'text' ? { type: 'text', text: part.text } : buildImageBlock(part.data),
          );

    return buildRow('user', message.timestamp, blocks, false);
  }

  if (entry.kind === AssistantEntry.kind && message?.role === 'assistant') {
    const blocks = message.content.map((part) =>
      match(part)
        .returnType<Block>()
        .with({ type: 'text' }, (text) => ({ type: 'text', text: text.text }))
        .with({ type: 'thinking' }, (thinking) => ({ type: 'thinking', text: thinking.thinking }))
        .with({ type: 'toolCall' }, (call) => ({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: JSON.stringify(call.arguments),
        }))
        .exhaustive(),
    );

    // A turn lost mid-request leaves the request's answer aborted, and the run sends it again.
    return buildRow('assistant', message.timestamp, blocks, message.stopReason === 'aborted');
  }

  if (entry.kind === ToolResultEntry.kind && message?.role === 'toolResult') {
    const text = message.content.flatMap((part) => (part.type === 'text' ? [part.text] : []));

    const images = message.content.flatMap((part) =>
      part.type === 'image' ? [buildImageBlock(part.data)] : [],
    );

    return buildRow(
      'user',
      message.timestamp,
      [
        {
          type: 'tool_result',
          toolUseID: message.toolCallId,
          text: text.join('\n'),
          isError: message.isError,
        },
        ...images,
      ],
      false,
    );
  }

  return null;
}

// A row carries no image, so an image reads as an omitted part that names its size.
function buildImageBlock(base64: string): Block {
  return { type: 'omitted', bytes: Buffer.byteLength(base64, 'base64') };
}

function buildRow(
  role: FullTranscriptRow['role'],
  at: number,
  blocks: readonly Block[],
  isCutOff: boolean,
): FullTranscriptRow {
  return { thread: 'main', role, at, blocks, truncated: isCutOff };
}
