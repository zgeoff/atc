import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubSessionStore } from '@atc/plugin-api/test-utils/build-stub-session-store';
import { openBridgeLineSocket } from '@atc/protocol/session';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubStorageBridge } from './start-stub-storage-bridge';

async function setupTest() {
  const path = join(createTempDir('atc-stub-storage-bridge-').path, 'bridge.sock');
  const store = buildStubSessionStore('{"kind":"stub-hello"}');

  const bridge = await startStubStorageBridge(path, store, { isCurrent: () => true });

  registerTestCleanup(() => bridge.stop());

  return {
    store,
    connect: async (hello: string) => {
      const socket = await openBridgeLineSocket(path, () => {});

      registerTestCleanup(() => {
        socket.end();
      });

      socket.writeLine(hello);

      return socket;
    },
  };
}

test('it hands a connection to the store that takes its first line', async () => {
  const ctx = await setupTest();

  await ctx.connect('{"kind":"stub-hello"}');

  await waitFor(() => {
    expect(ctx.store.connections.map((connection) => connection.firstLine)).toStrictEqual([
      '{"kind":"stub-hello"}',
    ]);
  });
});

test('it closes a connection whose first line no store takes', async () => {
  const ctx = await setupTest();
  const socket = await ctx.connect('{"kind":"hook"}');

  expect(socket.closed).resolves.toBeUndefined();
});
