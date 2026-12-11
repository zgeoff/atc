import type { EntryRecord } from '@earendil-works/pi-durable';
import { AssistantEntry } from '@earendil-works/pi-durable';

// The text parts of an assistant entry's answer, joined; null for any other entry.
export function readAssistantText(entry: EntryRecord): string | null {
  const message = AssistantEntry.is(entry) ? entry.model?.[0] : undefined;

  if (message?.role !== 'assistant') {
    return null;
  }

  return message.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('')
    .trim();
}
