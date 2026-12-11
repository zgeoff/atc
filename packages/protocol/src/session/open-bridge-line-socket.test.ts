import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { openBridgeLineSocket } from './open-bridge-line-socket';

function setupTest() {
  const directory = createTempDir('atc-bridge-line-socket-');
  const path = join(directory.path, 'bridge.sock');
  const received: Buffer[] = [];

  const server = Bun.listen({
    unix: path,
    socket: {
      data(_socket, chunk) {
        received.push(Buffer.from(chunk));
      },
      open(socket) {
        socket.write('7 end AAAA\nnot json either\n');
      },
    },
  });

  registerTestCleanup(() => {
    server.stop(true);
  });

  return { path, readReceived: () => Buffer.concat(received).toString('utf8') };
}

test('it hands each line the peer writes to the listener, JSON or not', async () => {
  const ctx = setupTest();
  const lines: string[] = [];

  const socket = await openBridgeLineSocket(ctx.path, (line) => {
    lines.push(line);
  });

  registerTestCleanup(() => {
    socket.end();
  });

  await waitFor(() => {
    expect(lines).toStrictEqual(['7 end AAAA', 'not json either']);
  });
});

test('it writes every byte of lines larger than the socket takes at once', async () => {
  const ctx = setupTest();
  const lines = ['a', 'b', 'c'].map((letter) => letter.repeat(1024 * 1024));

  const socket = await openBridgeLineSocket(ctx.path, () => {});

  registerTestCleanup(() => {
    socket.end();
  });

  for (const line of lines) {
    socket.writeLine(line);
  }

  await waitFor(() => {
    expect(ctx.readReceived()).toBe(lines.map((line) => `${line}\n`).join(''));
  });
});
