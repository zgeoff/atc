import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { openExecSession, openReverseForward } from '@impz/client';
import { TEST_TOKEN } from '@impz/testing';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createImpClientPort } from '../client/create-imp-client-port';
import { acquireSharedImpd } from './acquire-shared-impd';
import { startStubImpdGuest } from './start-stub-impd-guest';

async function setupTest() {
  const impd = await acquireSharedImpd();

  const directory = createTempDir('atc-impd-guest-').path;
  const guestRoot = join(directory, 'imp-guest');
  const guest = startStubImpdGuest({ upstreamUrl: impd.url, guestRoot });

  const admin = await impd.client.tokens.create({ name: 'admin', scope: 'manage' });

  await impd.client.imps.create({ name: 'atc-s1', image: 'ubuntu' });

  const port = createImpClientPort({ url: guest.url, readToken: () => admin.secret });

  return { impd, guest, guestRoot, directory, token: admin.secret, port };
}

test('it runs a command that waits for the end of its stdin, then prints', async () => {
  const ctx = await setupTest();

  const result = await ctx.port.runCommand('atc-s1', {
    argv: [
      'sh',
      '-c',
      String.raw`input=$(cat); printf "got %s\n" "$input"; printf "done\n" >&2; exit 3`,
    ],
    stdin: new TextEncoder().encode('the prompt'),
  });

  expect({
    code: result.code,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  }).toStrictEqual({ code: 3, stdout: 'got the prompt\n', stderr: 'done\n' });
});

test("it runs a command in its imp's HOME, on the guest PATH, with none of the launcher's env", async () => {
  const ctx = await setupTest();

  const result = await ctx.port.runCommand('atc-s1', {
    argv: [
      'sh',
      '-c',
      String.raw`pwd; printf "%s\n" "$HOME" "$PATH"; printenv XDG_CONFIG_HOME || echo unset`,
    ],
  });

  const home = join(ctx.guestRoot, 'atc-s1', 'home');

  expect({
    code: result.code,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  }).toStrictEqual({
    code: 0,
    stdout: `${home}\n${home}\n/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\nunset\n`,
    stderr: '',
  });
});

test('it sends output of many frames whole and in order on each channel', async () => {
  const ctx = await setupTest();

  const result = await ctx.port.runCommand('atc-s1', {
    argv: ['sh', '-c', 'seq 1 300000; seq 1 300000 >&2'],
  });

  const expected = `${Array.from({ length: 300_000 }, (_, at) => String(at + 1)).join('\n')}\n`;

  expect({
    code: result.code,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  }).toStrictEqual({ code: 0, stdout: expected, stderr: expected });
});

test('it signals the process group of a command and exits it with the signal', async () => {
  const ctx = await setupTest();

  const started = Promise.withResolvers<void>();

  const session = openExecSession({
    baseUrl: ctx.guest.url,
    token: ctx.token,
    start: { name: 'atc-s1', argv: ['sleep', '30'], tty: false },
    onStarted: () => {
      started.resolve();
    },
    onOutput: () => {},
    connect: (url, headers) => new WebSocket(url, { headers }),
  });

  registerTestCleanup(() => {
    session.stop();
  });

  await started.promise;

  session.sendSignal('SIGTERM');

  const outcome = await session.outcome;

  expect(outcome).toStrictEqual({ kind: 'exit', code: null, signal: 'SIGTERM' });
});

test('it ends a command whose socket closes before it exits', async () => {
  const ctx = await setupTest();

  const pid = Promise.withResolvers<number>();

  const session = openExecSession({
    baseUrl: ctx.guest.url,
    token: ctx.token,
    start: { name: 'atc-s1', argv: ['sh', '-c', 'echo $$; exec sleep 30'], tty: false },
    onStarted: () => {},
    onOutput: (_, data) => {
      pid.resolve(Number(new TextDecoder().decode(data).trim()));
    },
    connect: (url, headers) => new WebSocket(url, { headers }),
  });

  registerTestCleanup(() => {
    session.stop();
  });

  const leader = await pid.promise;

  session.stop();

  await waitFor(() => {
    expect(() => process.kill(leader, 0)).toThrow();
  });
});

test('it runs nothing for a token that cannot exec in the imp', async () => {
  const ctx = await setupTest();

  const other = await ctx.impd.client.tokens.create({
    name: 'other',
    scope: 'exec',
    imps: ['other-*'],
  });

  const port = createImpClientPort({ url: ctx.guest.url, readToken: () => other.secret });
  const marker = join(ctx.directory, 'ran');
  const ran = port.runCommand('atc-s1', { argv: ['touch', marker] });

  await expect(ran).rejects.toMatchObject({ code: 'NOT_FOUND' });

  expect(existsSync(marker)).toBeFalse();
});

test("it runs nothing for @impz/testing's public test token", async () => {
  const ctx = await setupTest();

  const port = createImpClientPort({ url: ctx.guest.url, readToken: () => TEST_TOKEN });
  const marker = join(ctx.directory, 'ran');
  const ran = port.runCommand('atc-s1', { argv: ['touch', marker] });

  await expect(ran).rejects.toMatchObject({ code: 'UNAUTHORIZED' });

  expect(existsSync(marker)).toBeFalse();
});

test("it refuses every request that bears @impz/testing's public test token", async () => {
  const ctx = await setupTest();

  const answer = await fetch(new URL('/rpc/imps/list', ctx.guest.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${TEST_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ json: {} }),
  });

  expect(answer.status).toBe(401);
});

test('it wakes a sleeping imp before it runs a command there', async () => {
  const ctx = await setupTest();

  await ctx.impd.client.imps.sleep({ name: 'atc-s1' });
  await ctx.port.runCommand('atc-s1', { argv: ['true'] });

  const imp = await ctx.impd.client.imps.get({ name: 'atc-s1' });

  expect(imp.state).toBe('running');
});

test.each([
  ['a terminal start', { name: 'atc-s1', argv: ['touch', 'ran'], tty: true }],
  ['an attach', { name: 'atc-s1', session: 'main' }],
] as const)(
  'it refuses %s, naming the missing terminal support, and starts nothing',
  async (_, start) => {
    const ctx = await setupTest();

    const session = openExecSession({
      baseUrl: ctx.guest.url,
      token: ctx.token,
      start,
      onStarted: () => {},
      onOutput: () => {},
      connect: (url, headers) => new WebSocket(url, { headers }),
    });

    registerTestCleanup(() => {
      session.stop();
    });

    const outcome = await session.outcome;

    expect(outcome).toStrictEqual({
      kind: 'failed',
      code: 'PRECONDITION_FAILED',
      message: expect.stringContaining('runs no terminal session'),
    });

    expect(existsSync(join(ctx.guestRoot, 'atc-s1', 'home', 'ran'))).toBeFalse();
  },
);

test('it carries the bytes of a reverse forward under the guest root both ways, with a slow reader', async () => {
  const ctx = await setupTest();

  const path = join(ctx.guestRoot, 'relay.sock');

  // The client acks each piece only once it has echoed the one before, so the guest's side waits
  // on its window.
  const forward = openReverseForward({
    baseUrl: ctx.guest.url,
    token: ctx.token,
    name: 'atc-s1',
    guest: { network: 'unix', path },
    connect: (url, headers) => new WebSocket(url, { headers }),
    onConnection: (accept) => {
      const echo: { sent: Promise<void> } = { sent: Promise.resolve() };

      const relay = accept({
        onData: (data) => {
          const copy = Uint8Array.from(data);

          echo.sent = (async () => {
            await echo.sent;

            await new Promise<void>((resolve) => {
              setImmediate(resolve);
            });

            await relay.waitForRoom();

            relay.send(copy);
          })();

          return echo.sent;
        },
        onEof: () => {
          echo.sent = (async () => {
            await echo.sent;

            relay.sendEof();
          })();
        },
        onClose: () => {},
      });
    },
  });

  registerTestCleanup(() => {
    forward.stop();
  });

  await forward.listening;

  const sent = new Uint8Array(3 * 1024 * 1024).map((_, at) => at % 251);

  const socket = connect(path);

  registerTestCleanup(() => {
    socket.destroy();
  });

  const received: Buffer[] = [];
  const ended = Promise.withResolvers<void>();

  socket.on('data', (chunk: Buffer) => {
    received.push(chunk);
  });

  socket.on('end', () => {
    ended.resolve();
  });

  socket.end(sent);

  await ended.promise;

  const echoed = Buffer.concat(received);

  expect({ bytes: echoed.byteLength, isSame: echoed.equals(sent) }).toStrictEqual({
    bytes: sent.byteLength,
    isSame: true,
  });
});

test('it holds back the bytes of a reverse forward while the guest side reads slowly, and loses none', async () => {
  const ctx = await setupTest();

  const path = join(ctx.guestRoot, 'relay.sock');

  const sent = new Uint8Array(3 * 1024 * 1024).map((_, at) => at % 251);

  // The client side writes far more than the window while the guest side reads one piece a tick,
  // and records how far its writes ran ahead of the reads.
  const progress = { readBytes: 0, maxLeadBytes: 0 };

  const forward = openReverseForward({
    baseUrl: ctx.guest.url,
    token: ctx.token,
    name: 'atc-s1',
    guest: { network: 'unix', path },
    connect: (url, headers) => new WebSocket(url, { headers }),
    onConnection: (accept) => {
      const relay = accept({ onData: () => {}, onEof: () => {}, onClose: () => {} });

      ignoreRejection(
        (async () => {
          for (let at = 0; at < sent.byteLength; at += 64 * 1024) {
            await relay.waitForRoom();

            relay.send(sent.subarray(at, at + 64 * 1024));

            progress.maxLeadBytes = Math.max(
              progress.maxLeadBytes,
              at + 64 * 1024 - progress.readBytes,
            );
          }

          relay.sendEof();
        })(),
        'the test reads the bytes from the guest side',
      );
    },
  });

  registerTestCleanup(() => {
    forward.stop();
  });

  await forward.listening;

  const socket = connect(path);

  registerTestCleanup(() => {
    socket.destroy();
  });

  const received: Buffer[] = [];
  const ended = Promise.withResolvers<void>();

  socket.on('data', (chunk: Buffer) => {
    received.push(chunk);

    progress.readBytes += chunk.byteLength;

    socket.pause();

    setImmediate(() => {
      socket.resume();
    });
  });

  socket.on('end', () => {
    ended.resolve();
  });

  socket.end();

  await ended.promise;

  const read = Buffer.concat(received);

  // The 1 MiB window, plus what the unix socket's own buffers hold.
  expect({
    bytes: read.byteLength,
    isSame: read.equals(sent),
    isHeldBack: progress.maxLeadBytes <= 2 * 1024 * 1024,
  }).toStrictEqual({ bytes: sent.byteLength, isSame: true, isHeldBack: true });
});

test('it refuses a reverse forward on a path outside the guest root and listens nowhere', async () => {
  const ctx = await setupTest();

  const path = join(ctx.directory, 'outside.sock');
  const forward = ctx.port.openReverseForward('atc-s1', path, () => {});

  await expect(forward.listening).rejects.toThrow();

  expect({ ended: await forward.ended, listening: existsSync(path) }).toStrictEqual({
    ended: { kind: 'failed', code: 'LISTEN_FAILED', message: expect.any(String) },
    listening: false,
  });
});

test('it stops listening and removes the socket file once the forward stops', async () => {
  const ctx = await setupTest();

  const path = join(ctx.guestRoot, 'relay.sock');
  const forward = ctx.port.openReverseForward('atc-s1', path, () => {});

  await forward.listening;

  forward.stop();

  await waitFor(() => {
    expect(existsSync(path)).toBeFalse();
  });
});

test("it ends an imp's commands and forwards once impd destroys it", async () => {
  const ctx = await setupTest();

  const path = join(ctx.guestRoot, 'relay.sock');
  const forward = ctx.port.openReverseForward('atc-s1', path, () => {});

  await forward.listening;

  const started = Promise.withResolvers<void>();

  const run = ctx.port.startCommand(
    'atc-s1',
    { argv: ['sh', '-c', 'echo up; exec sleep 30'], env: {} },
    () => {
      started.resolve();
    },
  );

  await started.promise;

  await ctx.port.destroyImp('atc-s1');

  expect({
    run: await run.ended,
    forward: await forward.ended,
    listening: existsSync(path),
  }).toStrictEqual({
    run: { kind: 'lost', error: expect.anything() },
    forward: { kind: 'lost' },
    listening: false,
  });
});
