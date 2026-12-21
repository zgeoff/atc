import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import { loadHelloAnswer } from './load-hello-answer';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-hello-answer-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  return {
    store,
    loadAnswer: () =>
      loadHelloAnswer(
        buildStubDaemonContext({ loadLastUsedAgent: () => store.loadLastUsedAgent() }),
        null,
      ),
  };
}

test('it reports a stored codex as the last-used agent instead of coercing it to claude', async () => {
  const ctx = await setupTest();

  await ctx.store.writeLastUsedAgent('codex');

  const answer = await ctx.loadAnswer();

  expect(answer).toMatchObject({ lastUsedAgent: 'codex' });
});

test('it reports claude as the last-used agent when the store holds none', async () => {
  const ctx = await setupTest();
  const answer = await ctx.loadAnswer();

  expect(answer).toMatchObject({ lastUsedAgent: 'claude' });
});
