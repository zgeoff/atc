import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Storage } from '@earendil-works/pi-durable';
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite';
import {
  createExpectAssertions,
  createStorageConformance,
} from '@earendil-works/pi-durable/testing';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { openBunSqliteDatabase } from './open-bun-sqlite-database';

async function setupTest(use: (storage: Storage) => Promise<void>) {
  const directory = createTempDir('atc-pi-sqlite-');

  const storage = await SqliteStorage.open(
    openBunSqliteDatabase(join(directory.path, 'store.sqlite')),
  );

  registerTestCleanup(async () => {
    await storage.close(BACKGROUND_CONTEXT);
  });

  await use(storage);
}

// Every case of pi-durable's storage contract, on a store over bun:sqlite.
test.each(
  createStorageConformance({
    assertions: createExpectAssertions(expect),
    withStorage: setupTest,
  }).map((conformance) => [conformance.name, conformance] as const),
)('it keeps the storage contract: %s', async (_name, conformance) => {
  await conformance.run();
});
