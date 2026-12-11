import type { ConversationView, EntryId } from '@earendil-works/pi-durable';
import { AssistantEntry } from '@earendil-works/pi-durable';
import { z } from 'zod';

export interface OutputProgress {
  // The answers the turn printed whole.
  readonly printed: ReadonlySet<EntryId>;

  // The text of the answer in flight that the turn printed so far.
  readonly streamed: string;
}

interface OutputChunks {
  readonly chunks: readonly string[];
  readonly progress: OutputProgress;
}

// The part of pi's live document that holds the answer in flight, as pi stores it while it streams.
const PARTIAL_MESSAGE_SCHEMA = z.object({ content: z.array(z.unknown()) });

const LIVE_SCHEMA = z.object({
  generation: z.object({ message: PARTIAL_MESSAGE_SCHEMA.optional() }).optional(),
});

// The text a view of the conversation adds to the turn's output: the growth of the answer in
// flight, then the rest of each answer that landed, which ends its line. An answer whose text the
// provider replaced as it ended prints whole on a line of its own.
export function collectOutputChunks(
  view: ConversationView,
  startEntry: EntryId | null,
  progress: OutputProgress,
): OutputChunks {
  const chunks: string[] = [];

  const printed = new Set(progress.printed);

  let streamed = progress.streamed;

  for (const entry of view.entries) {
    const isNew = startEntry === null || entry.id > startEntry;
    const content = AssistantEntry.is(entry) ? entry.model?.[0]?.content : undefined;

    if (!isNew || printed.has(entry.id) || content === undefined || typeof content === 'string') {
      continue;
    }

    printed.add(entry.id);

    const text = joinText(content);

    if (text !== '') {
      chunks.push(pickLandedChunk(text, streamed));

      streamed = '';
    }
  }

  const live = LIVE_SCHEMA.safeParse(view.docs['pi.live']);
  const partial = live.success ? (live.data.generation?.message?.content ?? []) : [];
  const partialText = joinText(partial);

  if (partialText.length > streamed.length && partialText.startsWith(streamed)) {
    chunks.push(partialText.slice(streamed.length));

    streamed = partialText;
  }

  return { chunks, progress: { printed, streamed } };
}

const TEXT_PART_SCHEMA = z.object({ type: z.literal('text'), text: z.string() });

function joinText(content: readonly unknown[]): string {
  const texts: string[] = [];

  for (const part of content) {
    const text = TEXT_PART_SCHEMA.safeParse(part);

    if (text.success) {
      texts.push(text.data.text);
    }
  }

  return texts.join('');
}

function pickLandedChunk(text: string, streamed: string): string {
  if (text.startsWith(streamed)) {
    return `${text.slice(streamed.length)}\n`;
  }

  return streamed === '' ? `${text}\n` : `\n${text}\n`;
}
