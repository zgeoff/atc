import type { SessionID, TurnEnd } from '@atcx/contract';
import { match } from 'ts-pattern';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { buildPriorTotals } from './build-prior-totals';
import type { SessionRegistry } from './create-session-registry';

interface UpdateSessionTurnDeps {
  readonly registry: Pick<SessionRegistry, 'sessions'>;
  readonly fleet: Pick<SessionFleetWriter, 'tryUpdateFleetEntry'>;
}

// A null end opens a turn. An end with usage came from a result, whose totals the session keeps.
export function updateSessionTurn(
  deps: UpdateSessionTurnDeps,
  id: SessionID,
  turnEnd: TurnEnd | null,
): void {
  const session = deps.registry.sessions.find((x) => x.id === id);

  if (session === undefined) {
    return;
  }

  session.turnEnd = turnEnd;

  const usage =
    turnEnd === null
      ? null
      : match(turnEnd)
          .with({ kind: 'done' }, () => null)
          .with({ kind: 'result' }, { kind: 'failed' }, (end) => end.usage)
          .exhaustive();

  if (usage !== null) {
    session.priorTotals = buildPriorTotals(session.priorTotals, usage);
  }

  void deps.fleet.tryUpdateFleetEntry(id, {
    turnOpen: turnEnd === null,
    ...(usage === null || session.priorTotals === undefined
      ? {}
      : { priorTotals: session.priorTotals }),
  });
}
