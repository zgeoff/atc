import { findEventSession } from './find-event-session';
import { findEventString } from './find-event-string';
import type { EventRecord } from './types';

export function findEventSessionID(event: EventRecord): string | undefined {
  const session = findEventSession(event);

  return (
    findEventString(event, 'sessionID') ??
    findEventString(event, 's') ??
    findEventString(event, 'session') ??
    (session && findEventString(session, 'id'))
  );
}
