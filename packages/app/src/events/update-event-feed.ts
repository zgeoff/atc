import { formatEventLine } from './format-event-line';
import { isEventRecord } from './is-event-record';
import type { EventLineOptions, EventLineState } from './types';
import { updateEventLineState } from './update-event-line-state';

export function updateEventFeed(
  line: string,
  state: EventLineState,
  now: Date,
  options: EventLineOptions,
): string | undefined {
  const event = parseEventLine(line);

  if (event === null) {
    return line;
  }

  const formatted = formatEventLine(event, state, now, options);

  updateEventLineState(state, event);

  return formatted;
}

function parseEventLine(line: string) {
  try {
    const value: unknown = JSON.parse(line);

    return isEventRecord(value) ? value : null;
  } catch {
    return null;
  }
}
