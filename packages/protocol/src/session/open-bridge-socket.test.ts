import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { openBridgeSocket } from './open-bridge-socket';

function setupTest() {
  const directory = createTempDir('atc-bridge-socket-');
  const path = join(directory.path, 'bridge.sock');
  const received: Buffer[] = [];

  const server = Bun.listen({
    unix: path,
    socket: {
      data(_socket, chunk) {
        received.push(Buffer.from(chunk));
      },
      open() {},
    },
  });

  registerTestCleanup(() => {
    server.stop(true);
  });

  return { path, readReceived: () => Buffer.concat(received).toString('utf8') };
}

test('it writes every byte of lines larger than the socket takes at once', async () => {
  const ctx = setupTest();
  const values = ['a', 'b', 'c'].map((letter) => letter.repeat(1024 * 1024));

  const socket = await openBridgeSocket(ctx.path, () => {});

  registerTestCleanup(() => {
    socket.end();
  });

  for (const value of values) {
    socket.writeLine({ value });
  }

  await waitFor(() => {
    expect(ctx.readReceived()).toBe(
      values.map((value) => `${JSON.stringify({ value })}\n`).join(''),
    );
  });
});
