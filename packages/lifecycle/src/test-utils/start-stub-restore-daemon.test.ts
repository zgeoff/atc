import { expect, onTestFinished, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRawDaemonClient as openDaemonClient } from '@atc/protocol/test-utils/open-raw-daemon-client';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubRestoreDaemon } from './start-stub-restore-daemon';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-stub-restore-daemon-');
  const socketPath = join(temporaryDirectory.path, 'daemon.sock');
  const daemon = startStubRestoreDaemon(socketPath);

  return { socketPath, daemon };
}

test('it answers a fleet restore with an empty result', async () => {
  const ctx = setupTest();

  const client = await openDaemonClient(ctx.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  const restored = await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  expect(restored).toStrictEqual({});
});

test('it answers each session list with the next reply the test pushed', async () => {
  const ctx = setupTest();

  const client = await openDaemonClient(ctx.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  ctx.daemon.lists.push({ sessions: [{ id: 's-1' }] }, { sessions: [] });

  const first = await client.sendRequest('session.list');
  const second = await client.sendRequest('session.list');

  expect(first).toStrictEqual({ sessions: [{ id: 's-1' }] });
  expect(second).toStrictEqual({ sessions: [] });
});

test('it withholds the answer to a session list once no reply is left', async () => {
  const ctx = setupTest();

  const client = await openDaemonClient(ctx.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  const listed = client.sendRequest('session.list');

  ignoreRejection(listed, 'the cleanup closes the client, which fails this request');

  await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  expect(Bun.peek.status(listed)).toBe('pending');
});

test('it refuses a method the test marks unknown the way a daemon that predates it does', async () => {
  const ctx = setupTest();

  const client = await openDaemonClient(ctx.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  ctx.daemon.unknown.add('agents.list');
  ctx.daemon.lists.push({ sessions: [] });

  const refused = client.sendRequest('agents.list');

  const listed = await client.sendRequest('session.list');

  await expect(refused).rejects.toMatchObject({
    code: 'unknown_method',
    message: "unknown method 'agents.list'",
  });

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it records the method of each request in order', async () => {
  const ctx = setupTest();

  const client = await openDaemonClient(ctx.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  ctx.daemon.lists.push({ sessions: [] });

  await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  await client.sendRequest('session.list');

  expect(ctx.daemon.methods).toStrictEqual(['fleet.restore', 'session.list']);
});

test('it answers a client whose line another client left half written', async () => {
  const ctx = setupTest();

  const client = await openDaemonClient(ctx.socketPath);

  registerTestCleanup(() => {
    client.stop();
  });

  const answered = Promise.withResolvers<void>();

  const raw = await Bun.connect({
    unix: ctx.socketPath,
    socket: {
      data() {
        answered.resolve();
      },
    },
  });

  registerTestCleanup(() => {
    raw.end();
  });

  raw.write(
    '{"id":"1","kind":"request","json":{"url":"/fleet/restore","body":{"json":{"cols":80,"rows":24}}}}\n{"id":"2","kind":"request","json":',
  );

  await answered.promise;

  const restored = await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  expect(restored).toStrictEqual({});
});

test('it stops listening once stopped', async () => {
  const ctx = setupTest();

  ctx.daemon.stop();

  await expect(openDaemonClient(ctx.socketPath)).rejects.toThrow();
});

test('it stops listening once the test finishes without a stop', () => {
  const path = join(tmpdir(), `atc-stub-restore-${randomUUID()}.sock`);
  let left: boolean | null = null;

  registerTestCleanup(() => {
    left = existsSync(path);

    rmSync(path, { force: true });
  });

  startStubRestoreDaemon(path);

  onTestFinished(() => {
    expect(left).toBeFalse();
  });
});
