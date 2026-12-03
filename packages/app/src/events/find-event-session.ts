import { isEventRecord } from './is-event-record';
import type { EventRecord } from './types';

export function findEventSession(event: EventRecord): EventRecord | undefined {
  return isEventRecord(event['session']) ? event['session'] : undefined;
}
