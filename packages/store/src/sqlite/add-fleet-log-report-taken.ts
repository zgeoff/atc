import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// Whether atc took a session's first log report, so a refused first report stays refused.
export const addFleetLogReportTaken: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('fleet').addColumn('log_report_taken', 'integer').execute();
  },
};
