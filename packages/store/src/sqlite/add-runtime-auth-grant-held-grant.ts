import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// The grant a host held before a rebind granted it again, so a failed rebind puts back that scope
// and filter, after a restart too.
export const addRuntimeAuthGrantHeldGrant: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('runtime_auth_grant').addColumn('held_grant', 'text').execute();
  },
};
