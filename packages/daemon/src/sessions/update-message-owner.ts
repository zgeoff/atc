import type { StateStore } from '@atc/store';
import type { AgentSessionID, SessionID } from '@atcx/contract';
import type { Session } from './session';

interface MessageOwnerChange {
  readonly session: SessionID;
  readonly previous: AgentSessionID | undefined;
  readonly next: AgentSessionID;
}

export function updateMessageOwner(
  store: Pick<StateStore, 'updateMessageOwner'>,
  sessions: readonly Pick<Session, 'id'>[],
  change: MessageOwnerChange,
): Promise<void> {
  const others = sessions
    .filter((session) => session.id !== change.session)
    .map((session) => session.id);

  return store.updateMessageOwner(change.session, change.previous, change.next, others);
}
