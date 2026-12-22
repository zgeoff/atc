import type { SessionID } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import type { SessionRegistry } from './create-session-registry';
import type { SessionCallbacks } from './session-callbacks';
import type { SessionChanges } from './session-changes';
import { updateRecordIdentity } from './update-record-identity';

interface UpdateSessionDeps {
  readonly registry: Pick<SessionRegistry, 'sessions' | 'requireExecution'>;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange' | 'tryWriteFleet' | 'writeStatus'>;
  readonly callbacks: Pick<SessionCallbacks, 'background' | 'onEvent' | 'findRecords' | 'log'>;
}

export function updateSession(
  deps: UpdateSessionDeps,
  id: SessionID,
  changes: SessionChanges,
): boolean | 'shared_host' | 'agent_named' {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session === undefined) {
    return false;
  }

  // the host owner's kill and forget would still end a sub-session in its
  // host, so it gets no detach or pin of its own
  if (
    session.parent !== null &&
    session.hostKey !== session.id &&
    (changes.parent === null || changes.pinned === true)
  ) {
    return 'shared_host';
  }

  if (changes.parent === null && session.parent !== null) {
    session.parent = null;

    deps.callbacks.onEvent('state', session);
  }

  const renameSkipped =
    changes.name !== undefined && changes.name !== '' && session.namedBy === 'agent';

  if (changes.name !== undefined && changes.name !== '' && !renameSkipped) {
    session.name = changes.name;
    session.namedBy = 'user';

    deps.callbacks.background.run('session-record event=unwritten', () =>
      updateRecordIdentity(deps, session),
    );

    deps.callbacks.onEvent('renamed', session);
  }

  if (changes.pinned !== undefined && changes.pinned !== session.pinned) {
    session.pinned = changes.pinned;

    deps.callbacks.onEvent('state', session);
  }

  deps.callbacks.background.run('fleet-write event=failed', () =>
    deps.fleet.tryWriteFleet(session.id),
  );

  deps.fleet.writeStatus();
  deps.fleet.emitChange();

  return renameSkipped ? 'agent_named' : true;
}
