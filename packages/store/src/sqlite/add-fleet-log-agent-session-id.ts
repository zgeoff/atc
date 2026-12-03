import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { StateStoreSchema } from './state-store-schema';

// The agent session whose logs atc reads, kept apart from the one the agent's hooks report.
export const addFleetLogAgentSessionID: Migration = {
  async up(db: Kysely<StateStoreSchema>) {
    await db.schema.alterTable('fleet').addColumn('log_agent_session_id', 'text').execute();
  },
};
