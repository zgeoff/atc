import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

export const addFleetATCAccess: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('fleet').addColumn('atc_access', 'text').execute();
    await db.schema.alterTable('fleet').addColumn('spawner_session_id', 'text').execute();
  },
};
