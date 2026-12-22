import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { runEvents } from './run-events';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-events-cli-');
  const out: string[] = [];

  return {
    socketPath: join(temporaryDirectory.path, 'events.sock'),
    out,
    writeOut: (buf: Buffer) => {
      out.push(buf.toString());
    },
    printError: mock(),
    exit: mock(),
  };
}

test('it exits nonzero with an error line when the daemon closes the stream before it sends an event', async () => {
  const ctx = setupTest();

  const listener = Bun.listen({
    unix: ctx.socketPath,
    socket: {
      open(socket) {
        socket.end();
      },
      data() {},
    },
  });

  registerTestCleanup(() => {
    listener.stop(true);
  });

  await runEvents(false, ctx);

  expect(ctx.printError).toHaveBeenCalledExactlyOnceWith(
    `atc events: the daemon at ${ctx.socketPath} closed the stream before it sent an event`,
  );

  expect(ctx.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test('it writes the events the daemon sends and exits cleanly when the daemon closes after them', async () => {
  const ctx = setupTest();

  const listener = Bun.listen({
    unix: ctx.socketPath,
    socket: {
      open(socket) {
        socket.write('{"version":7,"ev":"SessionRemoved","sessionID":"s-harbor"}\n');
        socket.end();
      },
      data() {},
    },
  });

  registerTestCleanup(() => {
    listener.stop(true);
  });

  await runEvents(false, ctx);

  expect(ctx.out.join('')).toBe('{"version":7,"ev":"SessionRemoved","sessionID":"s-harbor"}\n');
  expect(ctx.printError).not.toHaveBeenCalled();
  expect(ctx.exit).not.toHaveBeenCalled();
});

test('it exits nonzero with a hint when no daemon listens', async () => {
  const ctx = setupTest();

  await runEvents(false, ctx);

  expect(ctx.printError).toHaveBeenCalledExactlyOnceWith(
    `atc events: no daemon at ${ctx.socketPath} — start atc first`,
  );

  expect(ctx.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test('it prints one formatted line per event in pretty mode, across split chunks', async () => {
  const ctx = setupTest();
  const firstLine = Promise.withResolvers<void>();

  const listener = Bun.listen({
    unix: ctx.socketPath,
    socket: {
      open(socket) {
        socket.write(
          '{"ev":"SessionRemoved","sessionID":"s-1"}\n{"ev":"SessionAdded","session":{"id":"s-1","name":"cove-work","state":"idle",',
        );

        socket.flush();

        ignoreRejection(
          (async () => {
            await firstLine.promise;

            socket.write(
              '"lastMsg":"ready"}}\n{"ev":"SessionOutput","sessionID":"s-1"}\n\nnot json\n',
            );

            socket.end();
          })(),
          'the gate only resolves, and the test checks the lines that follow',
        );
      },
      data() {},
    },
  });

  registerTestCleanup(() => {
    listener.stop(true);
  });

  await runEvents(true, {
    ...ctx,
    writeOut: (buf) => {
      ctx.writeOut(buf);
      firstLine.resolve();
    },
    line: { color: false },
    now: () => new Date(2026, 0, 5, 8, 0, 1),
  });

  expect(ctx.out.join('')).toBe(
    '08:00:01 removed    s-1\n08:00:01 added      cove-work         idle     ready\n\nnot json\n',
  );

  expect(ctx.exit).not.toHaveBeenCalled();
});
