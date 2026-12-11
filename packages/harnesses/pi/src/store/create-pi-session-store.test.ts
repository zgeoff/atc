import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openBridgeLineSocket } from '@atc/protocol/session';
import { toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createFrameDecoder } from '../frames/create-frame-decoder';
import { encodeFrameParts } from '../frames/encode-frame-parts';
import { PI_DURABLE_VERSION } from '../storage/pi-durable-version';
import { startStubStorageBridge } from '../test-utils/start-stub-storage-bridge';
import { createPiSessionStore } from './create-pi-session-store';

async function setupTest() {
  const directory = createTempDir('atc-pi-store-');
  const bridgeSocket = join(directory.path, 'bridge.sock');
  const store = createPiSessionStore({ stateDir: directory.path, idleMs: 60_000 });
  const current = { turn: 1, token: 'token-1' };

  const bridge = await startStubStorageBridge(bridgeSocket, store, {
    isCurrent: (session, turn, token) =>
      session === toSessionID('s_pi') && turn === current.turn && token === current.token,
  });

  registerTestCleanup(async () => {
    await bridge.stop();
    await store.close();
  });

  return {
    directory: directory.path,
    store,
    endTurn: () => {
      current.turn += 1;
      current.token = `token-${current.turn}`;
    },
    connect: async (hello: Readonly<Record<string, unknown>>) => {
      const decoder = createFrameDecoder();
      const lines: string[] = [];
      const values: unknown[] = [];

      const socket = await openBridgeLineSocket(bridgeSocket, (line) => {
        lines.push(line);

        const reading = decoder.readPart(line);

        if (reading.kind === 'frame') {
          values.push(reading.value);
        }
      });

      registerTestCleanup(() => {
        socket.end();
      });

      socket.writeLine(
        JSON.stringify({
          kind: 'pi-storage',
          session: 's_pi',
          turn: 1,
          token: 'token-1',
          piDurable: PI_DURABLE_VERSION,
          ...hello,
        }),
      );

      return {
        lines,
        values,
        closed: socket.closed,
        call: (id: number, method: string, args: readonly unknown[]) => {
          for (const part of encodeFrameParts(id, { id, method, args })) {
            socket.writeLine(part);
          }
        },
      };
    },
  };
}

test('it welcomes the host of the current turn and answers its calls', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({});

  host.call(1, 'conversation', ['missing-conversation']);

  await waitFor(() => {
    expect({ lines: host.lines.slice(0, 1), values: host.values }).toStrictEqual({
      lines: ['{"kind":"pi-storage-welcome"}'],
      values: [{ id: 1, ok: true, value: undefined }],
    });
  });
});

test('it answers a call of a method the store lacks with an error, and keeps serving', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({});

  host.call(1, 'dropTables', []);
  host.call(2, 'conversation', ['missing-conversation']);

  await waitFor(() => {
    expect(host.values).toStrictEqual([
      {
        id: 1,
        ok: false,
        name: 'StorageRequestError',
        message: "the store has no method 'dropTables'",
      },
      { id: 2, ok: true, value: undefined },
    ]);
  });
});

test('it refuses the hello of a turn that is not the current one', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({ turn: 1, token: 'token-from-an-old-turn' });

  await host.closed;

  expect(host.lines).toStrictEqual(['{"kind":"pi-storage-refused","reason":"stale_turn"}']);
});

test('it refuses the hello of a host on another pi-durable version', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({ piDurable: '0.0.1' });

  await host.closed;

  expect(host.lines).toStrictEqual(['{"kind":"pi-storage-refused","reason":"version"}']);
});

test('it closes the connection of a host whose turn ended, before it serves the call', async () => {
  const ctx = await setupTest();
  const host = await ctx.connect({});

  await waitFor(() => {
    expect(host.lines).toStrictEqual(['{"kind":"pi-storage-welcome"}']);
  });

  ctx.endTurn();
  host.call(1, 'mintId', []);

  await host.closed;

  expect(host.values).toStrictEqual([]);
});

test('it closes the first connection of a turn when a second one opens', async () => {
  const ctx = await setupTest();
  const first = await ctx.connect({});

  await ctx.connect({});

  expect(first.closed).resolves.toBeUndefined();
});

test("it deletes a session's store folder when it removes the store", async () => {
  const ctx = await setupTest();

  const folder = join(ctx.directory, 'pi', 's_pi');

  const host = await ctx.connect({});

  host.call(1, 'mintId', []);

  await waitFor(() => {
    expect(host.values).toHaveLength(1);
  });

  await ctx.store.removeStore(toSessionID('s_pi'));

  expect(existsSync(folder)).toBeFalse();
});

test('it ignores a first line that is no storage hello', async () => {
  const ctx = await setupTest();

  expect(
    ctx.store.openConnection(
      '{"kind":"hook","event":"Stop"}',
      {
        onLine: () => {},
        onClose: () => {},
        onEnd: () => {},
        writeLine: () => Promise.resolve(),
        close: () => {},
      },
      { isCurrent: () => true },
    ),
  ).toBeFalse();
});
