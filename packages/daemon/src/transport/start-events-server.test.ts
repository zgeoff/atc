import { expect, test } from 'bun:test';
import { connect } from 'node:net';
import { join } from 'node:path';
import { subscribeToSocketLines } from '@atc/protocol/test-utils/subscribe-to-socket-lines';
import type { EventMsg } from '@atc/protocol/wire';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startEventsServer } from './start-events-server';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-events-server-');
  const snapshots: (readonly EventMsg[])[] = [];

  return {
    socketPath: join(temporaryDirectory.path, 'events.sock'),
    snapshots,
    collectSnapshot: () => {
      const snapshot: readonly EventMsg[] = [];

      snapshots.push(snapshot);

      return snapshot;
    },
  };
}

test('it disconnects a subscriber whose outbound queue overflows', async () => {
  const ctx = setupTest();

  const server = startEventsServer({
    socketPath: ctx.socketPath,
    collectSnapshot: ctx.collectSnapshot,

    queueBytes: 1024,
  });

  registerTestCleanup(() => {
    server.stop();
  });

  const slow = connect(ctx.socketPath);

  registerTestCleanup(() => {
    slow.destroy();
  });

  slow.pause();
  slow.on('error', () => {});

  const closed = Promise.withResolvers<void>();

  slow.on('close', () => {
    closed.resolve();
  });

  await waitFor(() => {
    expect(ctx.snapshots).toHaveLength(1);
  });

  // A synchronous burst outruns the subscriber's reads, fills the kernel
  // socket buffers, and then overflows the tiny queue on top of them.
  const big = 'x'.repeat(65_536);

  for (let count = 0; count < 100; count++) {
    server.broadcast({ version: 4, ev: 'SessionRenamed', sessionID: 'sx', name: big });
  }

  // A paused socket never reads the server's FIN; resuming lets the client
  // observe the disconnect the overflow caused.
  slow.on('data', () => {});
  slow.resume();

  await expect(closed.promise).toResolve();
});

test('it serves a new subscriber after disconnecting one whose queue overflowed', async () => {
  const ctx = setupTest();

  const server = startEventsServer({
    socketPath: ctx.socketPath,
    collectSnapshot: ctx.collectSnapshot,

    queueBytes: 1024,
  });

  registerTestCleanup(() => {
    server.stop();
  });

  const slow = connect(ctx.socketPath);

  registerTestCleanup(() => {
    slow.destroy();
  });

  slow.pause();
  slow.on('error', () => {});

  const closed = Promise.withResolvers<void>();

  slow.on('close', () => {
    closed.resolve();
  });

  await waitFor(() => {
    expect(ctx.snapshots).toHaveLength(1);
  });

  // A synchronous burst outruns the subscriber's reads, fills the kernel
  // socket buffers, and then overflows the tiny queue on top of them.
  const big = 'x'.repeat(65_536);

  for (let count = 0; count < 100; count++) {
    server.broadcast({ version: 4, ev: 'SessionRenamed', sessionID: 'sx', name: big });
  }

  // A paused socket never reads the server's FIN; resuming lets the client
  // observe the disconnect the overflow caused.
  slow.on('data', () => {});
  slow.resume();

  await closed.promise;

  const fresh = await subscribeToSocketLines(ctx.socketPath);

  await waitFor(() => {
    expect(ctx.snapshots).toHaveLength(2);
  });

  server.broadcast({ version: 4, ev: 'SessionRemoved', sessionID: 'sx' });

  const lines = await fresh.waitForLine(1);

  expect(lines.map((line): unknown => JSON.parse(line))).toStrictEqual([
    { version: 4, ev: 'SessionRemoved', sessionID: 'sx' },
  ]);
});

test('it ignores what a subscriber writes and keeps streaming events to it', async () => {
  const ctx = setupTest();

  const server = startEventsServer({
    socketPath: ctx.socketPath,
    collectSnapshot: ctx.collectSnapshot,
  });

  registerTestCleanup(() => {
    server.stop();
  });

  const subscriber = await subscribeToSocketLines(ctx.socketPath);

  await waitFor(() => {
    expect(ctx.snapshots).toHaveLength(1);
  });

  subscriber.write('{"m":"session.kill"}\nnot even json\n');

  // The server reads the garbage on its own turn, so each poll sends another event: a server
  // that dropped the subscriber for it would stop delivering them.
  let sent = 0;

  await waitFor(() => {
    server.broadcast({ version: 4, ev: 'SessionRemoved', sessionID: `after-garbage-${sent++}` });

    expect(subscriber.lines.length).toBeGreaterThanOrEqual(3);
  });

  expect(JSON.parse(subscriber.lines[0] ?? '')).toStrictEqual({
    version: 4,
    ev: 'SessionRemoved',
    sessionID: 'after-garbage-0',
  });
});
