import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// The skill folders and the permission mode a session runs under, so a restore brings it back with
// both.
export const addFleetSkillsPermissionMode: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('fleet').addColumn('skills', 'text').execute();
    await db.schema.alterTable('fleet').addColumn('permission_mode', 'text').execute();
  },
};
