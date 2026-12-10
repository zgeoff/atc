import type { DaemonID, Turn } from '@atcx/contract';
import { TURN_END_SCHEMA, TURN_STATES, toSessionID } from '@atcx/contract';
import { isOneOf } from '@zgeoff/std';
import type { Kysely } from 'kysely';
import { buildEventRow } from '../events/build-event-row';
import type { TurnStore } from '../fleet/fleet-entry';
import { readStaleOwner } from '../fleet/read-stale-owner';
import { requireCurrentOwnership } from '../fleet/require-current-ownership';
import type { StateStoreSchema } from '../sqlite/state-store-schema';

export function createTurnStore(db: Kysely<StateStoreSchema>, daemonID: DaemonID): TurnStore {
  return {
    addTurn: async (sessionID, turn) => {
      const effectRef = turn.effectRef ?? null;

      await db.transaction().execute(async (trx) => {
        await requireCurrentOwnership(trx, daemonID, [sessionID]);

        await trx
          .insertInto('turns')
          .values({
            session_id: sessionID,
            number: turn.number,
            state: 'queued',
            prompt: turn.prompt,
            effect_ref: effectRef,
            turn_end: null,
          })

          // A terminal's prompt can start the turn before its queued row lands.
          .onConflict((conflict) =>
            conflict.columns(['session_id', 'number']).doUpdateSet({ effect_ref: effectRef }),
          )
          .execute();
      });
    },

    recordTurnEvent: async (hookEvent, ev, at, turn) => {
      const sessionID = toSessionID(hookEvent.atcId);

      // A daemon that no longer owns the session writes neither the events nor the turn, so the
      // owner's own end stays the only one.
      await db.transaction().execute(async (trx) => {
        if ((await readStaleOwner(trx, daemonID, [sessionID])) !== undefined) {
          return;
        }

        if (turn.kind === 'started') {
          // A typed turn in a terminal has no row until it starts.
          await trx
            .insertInto('turns')
            .values({
              session_id: sessionID,
              number: turn.number,
              state: 'running',
              prompt: turn.prompt,
              effect_ref: null,
              turn_end: null,
            })
            .onConflict((conflict) =>
              conflict
                .columns(['session_id', 'number'])
                .doUpdateSet({ state: 'running' })
                .where('turns.state', '=', 'queued'),
            )
            .execute();

          if (ev !== null) {
            await trx
              .insertInto('events')
              .values(buildEventRow(hookEvent, ev, at))
              .execute();
          }

          return;
        }

        const end = JSON.stringify(turn.end);

        // A turn ends once: a second end of the same turn writes nothing.
        const ended = await trx
          .updateTable('turns')
          .set({ state: 'ended', turn_end: end })
          .where('session_id', '=', sessionID)
          .where('number', '=', turn.number)
          .where('state', '!=', 'ended')
          .executeTakeFirst();

        if (ended.numUpdatedRows === 0n) {
          return;
        }

        if (ev !== null) {
          await trx
            .insertInto('events')
            .values(buildEventRow(hookEvent, ev, at))
            .execute();
        }

        await trx
          .insertInto('events')
          .values({
            ...buildEventRow(hookEvent, null, at),
            event: 'TurnEnded',
            kind: 'turn.ended',
            detail: ev?.detail ?? null,
            turn: turn.number,
            turn_end: end,
          })
          .execute();

        if (turn.priorTotals !== undefined) {
          await trx
            .updateTable('fleet')
            .set({ prior_totals: JSON.stringify(turn.priorTotals) })
            .where('session_id', '=', sessionID)
            .execute();
        }
      });
    },

    readTurn: async (sessionID, number) => {
      const base = db
        .selectFrom('turns')
        .select(['number', 'state', 'turn_end'])
        .where('session_id', '=', sessionID);

      const query =
        number === null
          ? base.orderBy('number', 'desc').limit(1)
          : base.where('number', '=', number);

      const row = await query.executeTakeFirst();

      return row === undefined ? null : toTurn(row);
    },

    readTurnByEffect: async (effectRef) => {
      const row = await db
        .selectFrom('turns')
        .select(['session_id', 'number'])
        .where('effect_ref', '=', effectRef)
        .executeTakeFirst();

      return row === undefined
        ? null
        : { sessionID: toSessionID(row.session_id), number: row.number };
    },
  };
}

// A turn whose stored end cannot be read reads as ended with no end, which a reader can tell
// from a running turn.
function toTurn(row: Readonly<{ number: number; state: string; turn_end: string | null }>): Turn {
  const state = isOneOf(row.state, TURN_STATES) ? row.state : 'ended';
  const end = row.turn_end === null ? null : TURN_END_SCHEMA.safeParse(parseJSON(row.turn_end));

  return { number: row.number, state, end: end?.success === true ? end.data : null };
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
