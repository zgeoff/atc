import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// Who last named a session, and 1 for a session that crashed right after a restore started it. A
// row from before the columns holds null in both, which reads as an automatic name and no crash.
export const addFleetNamedByCrashed: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('fleet').addColumn('named_by', 'text').execute();
    await db.schema.alterTable('fleet').addColumn('crashed', 'integer').execute();
  },
};
