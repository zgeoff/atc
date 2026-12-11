import type { EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { AssistantEntry } from '@earendil-works/pi-durable';
import { OUTCOME_TOOL_NAME } from '../constants';

interface SubmissionSpan {
  // The submission's input entry, and the answer that settled it.
  readonly input: EntryId;
  readonly answer: EntryId;
}

// The outcome of the last outcome call in the submission's own run, between its input and its
// answer. A run the turn carried on can report an outcome of its own, which never counts.
export function findSubmissionOutcome(
  entries: readonly EntryRecord[],
  span: SubmissionSpan,
  outcomes: ReadonlyMap<string, unknown>,
): { readonly value: unknown } | null {
  const callIDs = entries
    .filter((entry) => entry.id > span.input && entry.id <= span.answer)
    .flatMap((entry) => collectOutcomeCallIDs(entry))
    .filter((callID) => outcomes.has(callID));

  const callID = callIDs.at(-1);

  return callID === undefined ? null : { value: outcomes.get(callID) };
}

function collectOutcomeCallIDs(entry: EntryRecord): string[] {
  const message = AssistantEntry.is(entry) ? entry.model?.[0] : undefined;

  if (message?.role !== 'assistant') {
    return [];
  }

  return message.content.flatMap((part) =>
    part.type === 'toolCall' && part.name === OUTCOME_TOOL_NAME ? [part.id] : [],
  );
}
