import { findEventSession } from './find-event-session';
import { findEventSessionID } from './find-event-session-id';
import { findEventString } from './find-event-string';
import type { EventLineState, EventRecord } from './types';

export function updateEventLineState(state: EventLineState, event: EventRecord): void {
  const sessionID = findEventSessionID(event);
  const ev = findEventString(event, 'ev');
  const session = findEventSession(event);
  const sessionName = session && findEventString(session, 'name');

  if (sessionID !== undefined && sessionName !== undefined) {
    state.names.set(sessionID, sessionName);
  }

  if (sessionID !== undefined && ev === 'SessionRenamed') {
    const name = findEventString(event, 'name');

    if (name !== undefined) {
      state.names.set(sessionID, name);
    }
  }

  if (sessionID !== undefined && ev === 'SessionRemoved') {
    state.names.delete(sessionID);
  }

  const request = findEventString(event, 'request');

  if (request === undefined) {
    return;
  }

  if (ev === 'PermissionRequested' && sessionID !== undefined) {
    state.requests.set(request, sessionID);
  }

  if (ev === 'PermissionResolved') {
    state.requests.delete(request);
  }
}
