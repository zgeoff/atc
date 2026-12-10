import { expect, test } from 'bun:test';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { HarnessRelay } from '@atc/plugin-api';
import type { HookEvent } from '@atc/protocol/session';
import { toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { startHookServer } from './start-hook-server';

function setupTest() {
  const directory = createTempDir('atc-hook-server-');
  const path = join(directory.path, 'reporter.sock');
  const events: HookEvent[] = [];
  const routed: { firstLine: string; relay: HarnessRelay }[] = [];
  const offered: string[] = [];

  const server = startHookServer(
    (event) => {
      events.push(event);
    },
    path,
    (firstLine, relay) => {
      offered.push(firstLine);

      if (firstLine !== '{"kind":"stub-store"}') {
        return false;
      }

      routed.push({ firstLine, relay });

      return true;
    },
  );

  registerTestCleanup(() => {
    server.stop(true);
  });

  return {
    events,
    routed,
    offered,
    connect: () => {
      const socket = createConnection(path);
      const received: Buffer[] = [];

      socket.on('data', (chunk: Buffer) => {
        received.push(chunk);
      });

      registerTestCleanup(() => {
        socket.destroy();
      });

      return {
        socket,
        readReceived: () => Buffer.concat(received).toString('utf8'),
      };
    },
  };
}

test('it hands a connection whose first line the route takes, with its later lines, to the route', async () => {
  const ctx = setupTest();
  const client = ctx.connect();
  const lines: string[] = [];

  client.socket.write('{"kind":"stub-store"}\n');

  await waitFor(() => {
    expect(ctx.routed).toHaveLength(1);
  });

  const [route] = ctx.routed;

  invariant(route);

  route.relay.onLine((line) => {
    lines.push(line);
  });

  client.socket.write('{"call":"read"}\n');

  await waitFor(() => {
    expect(lines).toStrictEqual(['{"call":"read"}']);
  });
});

test('it reads a connection whose first line no route takes as hook lines', async () => {
  const ctx = setupTest();
  const client = ctx.connect();
  const first = JSON.stringify({ atcId: 's-1', event: 'Stop', payload: {} });
  const second = JSON.stringify({ atcId: 's-1', event: 'Notification', payload: {} });

  client.socket.write(`${first}\n${second}\n`);

  await waitFor(() => {
    expect(ctx.events).toStrictEqual([
      { atcId: toSessionID('s-1'), event: 'Stop', payload: {} },
      { atcId: toSessionID('s-1'), event: 'Notification', payload: {} },
    ]);
  });

  expect(ctx.offered).toStrictEqual([first]);
});

test('it writes every byte of lines larger than the socket takes at once to a slow reader', async () => {
  const ctx = setupTest();
  const client = ctx.connect();

  client.socket.pause();
  client.socket.write('{"kind":"stub-store"}\n');

  await waitFor(() => {
    expect(ctx.routed).toHaveLength(1);
  });

  const [route] = ctx.routed;

  invariant(route);

  const lines = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(512 * 1024));
  const written = Promise.all(lines.map((line) => route.relay.writeLine(line)));

  client.socket.resume();

  await written;

  await waitFor(() => {
    expect(client.readReceived()).toBe(lines.map((line) => `${line}\n`).join(''));
  });
});

test("it tells a routed connection's relay when the peer closes the connection", async () => {
  const ctx = setupTest();
  const client = ctx.connect();
  const closes: string[] = [];

  client.socket.write('{"kind":"stub-store"}\n');

  await waitFor(() => {
    expect(ctx.routed).toHaveLength(1);
  });

  const [route] = ctx.routed;

  invariant(route);

  route.relay.onClose(() => {
    closes.push('closed');
  });

  client.socket.destroy();

  await waitFor(() => {
    expect(closes).toStrictEqual(['closed']);
  });
});
