import type { SessionID, TurnUsage } from '@atcx/contract';
import type { SessionRegistry } from './create-session-registry';

interface UpdateSessionTurnDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
}

// Keeps the agent session's running totals after a turn as the session's prior totals for its next
// turn. The turn's end event writes them to the fleet row.
export function updateSessionTurn(
  deps: UpdateSessionTurnDeps,
  id: SessionID,
  totals: TurnUsage,
): void {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session !== undefined) {
    session.priorTotals = totals;
  }
}
