import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// Who last named a session. A row from before the column holds null, which reads as an automatic
// name.
export const addFleetNamedBy: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('fleet').addColumn('named_by', 'text').execute();
  },
};
