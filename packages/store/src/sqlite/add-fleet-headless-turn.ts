import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// Whether a session's headless turn has no end yet, and the usage totals of its previous result.
export const addFleetHeadlessTurn: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('fleet').addColumn('turn_open', 'integer').execute();
    await db.schema.alterTable('fleet').addColumn('prior_totals', 'text').execute();
  },
};
