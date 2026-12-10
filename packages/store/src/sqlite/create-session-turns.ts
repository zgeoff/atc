import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// Each turn a session runs, with its end; the turn.ended event's number and end; and a session's
// mode with the options its turns run under. The turns table replaces the fleet's open-turn flag.
export const createSessionTurns: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema
      .createTable('turns')
      .ifNotExists()
      .addColumn('session_id', 'text', (column) => column.notNull())
      .addColumn('number', 'integer', (column) => column.notNull())
      .addColumn('state', 'text', (column) => column.notNull())
      .addColumn('prompt', 'text', (column) => column.notNull())
      .addColumn('effect_ref', 'text', (column) => column.unique())
      .addColumn('turn_end', 'text')
      .addPrimaryKeyConstraint('turns_pk', ['session_id', 'number'])
      .execute();

    await db.schema.alterTable('events').addColumn('turn', 'integer').execute();
    await db.schema.alterTable('events').addColumn('turn_end', 'text').execute();
    await db.schema.alterTable('fleet').addColumn('mode', 'text').execute();
    await db.schema.alterTable('fleet').addColumn('output_schema', 'text').execute();
    await db.schema.alterTable('fleet').addColumn('tools', 'text').execute();
    await db.schema.alterTable('fleet').dropColumn('turn_open').execute();
  },
};
