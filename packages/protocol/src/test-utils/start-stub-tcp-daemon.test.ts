import { expect, onTestFinished, test } from 'bun:test';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { openRawDaemonClient as openDaemonClient } from './open-raw-daemon-client';
import { startStubTCPDaemon } from './start-stub-tcp-daemon';

test('it answers a request with an ok that holds its method', async () => {
  const daemon = startStubTCPDaemon();

  const client = await openDaemonClient({ hostname: '127.0.0.1', port: daemon.port });

  registerTestCleanup(() => {
    client.stop();
  });

  const answer = await client.sendRequest('session.list');

  expect(answer).toStrictEqual({ method: 'session.list' });
});

test('it records the method of every request in arrival order', async () => {
  const daemon = startStubTCPDaemon();

  const client = await openDaemonClient({ hostname: '127.0.0.1', port: daemon.port });

  registerTestCleanup(() => {
    client.stop();
  });

  await client.sendRequest('daemon.ping');
  await client.sendRequest('session.list');

  expect(daemon.seen).toStrictEqual(['daemon.ping', 'session.list']);
});

test('it answers a request split across two writes once its line ends', async () => {
  const daemon = startStubTCPDaemon();
  const answers: string[] = [];
  const answered = Promise.withResolvers<void>();

  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port: daemon.port,
    socket: {
      data(_socket, buf) {
        answers.push(buf.toString());
        answered.resolve();
      },
    },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  socket.write('{"id":"7","kind":"request","json":{"url":"/daemon/ping",');

  await waitFor(() => {
    expect(daemon.reads).toBe(1);
  });

  socket.write('"body":{"json":{}}}}\n');

  await answered.promise;

  expect(answers).toStrictEqual([
    '{"id":"7","kind":"response","json":{"body":{"json":{"method":"daemon.ping"}}}}\n',
  ]);
});

test('it counts each read it takes from a connection', async () => {
  const daemon = startStubTCPDaemon();

  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port: daemon.port,
    socket: { data() {} },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  socket.write('{"id":"1",');

  await waitFor(() => {
    expect(daemon.reads).toBe(1);
  });
});

test('it stops listening once stopped', async () => {
  const daemon = startStubTCPDaemon();

  daemon.stop();

  const connecting = openDaemonClient({ hostname: '127.0.0.1', port: daemon.port });

  await expect(connecting).rejects.toMatchObject({ code: 'ECONNREFUSED' });
});

test('it stops listening once the test finishes without a stop', () => {
  const daemon = startStubTCPDaemon();

  onTestFinished(async () => {
    await expect(
      Bun.connect({ hostname: '127.0.0.1', port: daemon.port, socket: { data() {} } }),
    ).rejects.toThrow();
  });
});
