import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { toSessionID } from '@atcx/contract';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Storage } from '@earendil-works/pi-durable';
import {
  createExpectAssertions,
  createStorageConformance,
} from '@earendil-works/pi-durable/testing';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { PI_DURABLE_VERSION } from '../storage/pi-durable-version';
import { createPiSessionStore } from '../store/create-pi-session-store';
import { startStubStorageBridge } from '../test-utils/start-stub-storage-bridge';
import { openStorageClient } from './open-storage-client';

interface ClientTurn {
  readonly turn: number;
  readonly token: string;
}

async function setupTest() {
  const directory = createTempDir('atc-pi-client-');
  const bridgeSocket = join(directory.path, 'bridge.sock');
  const store = createPiSessionStore({ stateDir: directory.path, idleMs: 60_000 });

  const bridge = await startStubStorageBridge(bridgeSocket, store, {
    isCurrent: (session, turn, token) =>
      session === toSessionID('s_pi') && turn === 1 && token === 'token-1',
  });

  registerTestCleanup(async () => {
    await bridge.stop();
    await store.close();
  });

  return {
    open: (clientTurn: ClientTurn) =>
      openStorageClient(bridgeSocket, {
        kind: 'pi-storage',
        session: 's_pi',
        piDurable: PI_DURABLE_VERSION,
        ...clientTurn,
      }),
  };
}

// Every case of pi-durable's storage contract, through the client, the frames and the daemon's
// store, as a host's Harness reaches its store.
test.each(
  createStorageConformance({
    assertions: createExpectAssertions(expect),
    withStorage: async (use: (storage: Storage) => Promise<void>) => {
      const ctx = await setupTest();
      const client = await ctx.open({ turn: 1, token: 'token-1' });

      registerTestCleanup(async () => {
        await client.storage.close(BACKGROUND_CONTEXT);
      });

      await use(client.storage);
    },
  }).map((conformance) => [conformance.name, conformance] as const),
)('it keeps the storage contract across the bridge: %s', async (_name, conformance) => {
  await conformance.run();
});

test('it rejects the open of a client whose turn is no longer current, as stale', async () => {
  const ctx = await setupTest();

  expect(ctx.open({ turn: 1, token: 'token-0' })).rejects.toThrow(/stale_turn/u);
});
