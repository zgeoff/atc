import { existsSync } from 'node:fs';
import type { CompiledQuery } from 'kysely';
import { createStateStore } from '../stores/create-state-store';
import type { StateStore } from '../stores/create-state-store';
import { createMigratedStateDB } from './create-migrated-state-db';

// A new database starts as a copy of the run's migrated template, and a test's store never syncs
// to disk: a migration and a sync at each commit cost a test tens of milliseconds.
export function openTestStateStore(
  dbPath: string,
  onQuery?: (query: CompiledQuery) => void,
): Promise<StateStore> {
  if (!existsSync(dbPath)) {
    createMigratedStateDB(dbPath);
  }

  return createStateStore(dbPath, onQuery, { syncs: 'never' });
}
