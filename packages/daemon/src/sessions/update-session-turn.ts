import type { SessionID, TurnEnd, TurnUsage } from '@atcx/contract';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import type { SessionRegistry } from './create-session-registry';

interface UpdateSessionTurnDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'tryUpdateFleetEntry'>;
}

// A null end opens a turn. An end with the agent session's running totals keeps them as the
// session's prior totals for the next turn.
export function updateSessionTurn(
  deps: UpdateSessionTurnDeps,
  id: SessionID,
  turnEnd: TurnEnd | null,
  totals?: TurnUsage,
): void {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session === undefined) {
    return;
  }

  session.turnEnd = turnEnd;

  if (totals !== undefined) {
    session.priorTotals = totals;
  }

  void deps.fleet.tryUpdateFleetEntry(id, {
    turnOpen: turnEnd === null,
    ...(totals === undefined ? {} : { priorTotals: totals }),
  });
}
