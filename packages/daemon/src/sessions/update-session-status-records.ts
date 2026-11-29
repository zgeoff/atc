import type { SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import type { SessionRegistry } from './create-session-registry';
import type { SessionCallbacks } from './session-callbacks';
import type { StatusRecord } from './types';

interface UpdateSessionStatusRecordsDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange'>;
  readonly callbacks: Pick<SessionCallbacks, 'onEvent'>;
}

// Keeps the records the agent reported under its own, the ones with an id, on the session, so a
// client reads them in the session's descriptor.
export function updateSessionStatusRecords(
  deps: UpdateSessionStatusRecordsDeps,
  id: SessionID,
  children: readonly StatusRecord[],
): boolean {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session === undefined) {
    return false;
  }

  const held = session.statusRecords ?? [];

  if (JSON.stringify(held) === JSON.stringify(children)) {
    return false;
  }

  if (children.length === 0) {
    delete session.statusRecords;
  } else {
    session.statusRecords = children;
  }

  deps.callbacks.onEvent('state', session);
  deps.fleet.emitChange();

  return true;
}
