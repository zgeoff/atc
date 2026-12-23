import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeStubProgram } from '@atc/core/test-utils/write-stub-program';
import type { HarnessRelay } from '@atc/plugin-api';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createImpClientPort } from '../client/create-imp-client-port';
import { createImpProvider } from '../create-imp-provider';
import { startGuestBackedImpd } from './start-guest-backed-impd';

test('it leaves no process, socket or temp folder behind once it stops', async () => {
  const directory = createTempDir('atc-guest-backed-').path;
  const guestRoot = join(directory, 'imp-guest');

  const backed = await startGuestBackedImpd({ guestRoot, image: 'ubuntu' });

  const port = createImpClientPort({ url: backed.url, readToken: () => backed.adminToken });
  const path = join(guestRoot, 'relay.sock');

  await port.createImp({ name: 'atc-s1', image: 'ubuntu' });

  const forward = port.openReverseForward('atc-s1', path, () => {});

  await forward.listening;

  const pid = Promise.withResolvers<number>();

  port.startCommand('atc-s1', { argv: ['sh', '-c', 'echo $$; exec sleep 30'], env: {} }, (data) => {
    pid.resolve(Number(new TextDecoder().decode(data).trim()));
  });

  const leader = await pid.promise;

  await backed.stop();

  await waitFor(() => {
    expect(() => process.kill(leader, 0)).toThrow();
  });

  expect({ folders: readdirSync(directory), listening: existsSync(path) }).toStrictEqual({
    folders: ['imp-guest'],
    listening: false,
  });
});

test('it starts and stops in a plain bun process, outside bun test', async () => {
  const directory = createTempDir('atc-guest-backed-').path;

  const script = writeStubProgram(
    directory,
    'launch.ts',
    [
      `import { startGuestBackedImpd } from ${JSON.stringify(join(import.meta.dir, 'start-guest-backed-impd.ts'))};`,
      `const backed = await startGuestBackedImpd({ guestRoot: ${JSON.stringify(join(directory, 'imp-guest'))}, registerCleanup: false });`,
      `const answer = await fetch(new URL('/rpc/imps/list', backed.url), { method: 'POST', headers: { authorization: 'Bearer ' + backed.adminToken, 'content-type': 'application/json' }, body: JSON.stringify({ json: {} }) });`,
      'await backed.stop();',
      'console.log(answer.status);',
    ].join('\n'),
  );

  const launched = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe' });

  registerTestCleanup(() => {
    launched.kill('SIGKILL');
  });

  const [code, stdout] = await Promise.all([launched.exited, new Response(launched.stdout).text()]);

  expect({
    code,
    stdout,
    folders: readdirSync(directory).toSorted(),
  }).toStrictEqual({ code: 0, stdout: '200\n', folders: ['imp-guest', 'launch.ts'] });
});

test('it stops what it started and removes its temp folder when its start fails partway', async () => {
  const directory = createTempDir('atc-guest-backed-').path;

  const started = startGuestBackedImpd({
    guestRoot: join(directory, 'imp-guest'),

    // impd takes the test image's name into a file name, and a file name this long fails.
    image: 'x'.repeat(300),
  });

  await expect(started).rejects.toThrow();

  expect(readdirSync(directory)).toStrictEqual(['imp-guest']);
});

test('it runs a headless turn through the imp provider to its result, and relays the hook its stand-in sent', async () => {
  const directory = createTempDir('atc-guest-backed-').path;
  const guestRoot = join(directory, 'imp-guest');

  const backed = await startGuestBackedImpd({ guestRoot, image: 'ubuntu' });

  const provider = createImpProvider(
    createImpClientPort({ url: backed.url, readToken: () => backed.adminToken }),
    { guestDir: join(guestRoot, 'atc'), image: 'ubuntu' },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    provider.dispose();
  });

  await provider.prepareHost({ host: 's1', daemonID: 'd1' });

  // The stand-in sends one hook line to the reporter socket, prints the answer as its result, and
  // closes the socket whole, as atc's reporter does.
  const standIn = writeStubProgram(
    directory,
    'stand-in.ts',
    [
      "import { connect } from 'node:net';",
      "const socket = connect(process.env.ATC_SOCKET ?? '');",
      String.raw`socket.write(JSON.stringify({ hook: 'Stop' }) + '\n');`,
      "socket.once('data', (data) => { console.log('result ' + String(data).trim()); socket.destroy(); });",
    ].join('\n'),
  );

  const hooks: string[] = [];

  invariant(provider.startProcess, 'the imp provider starts processes');

  const turn = provider.startProcess({
    host: 's1',
    bin: process.execPath,
    args: [standIn],
    cwd: directory,
    env: {},
    withheldEnv: [],
    stdin: '',
    relay: {
      session: 's1',
      onRelay: (relay: HarnessRelay) => {
        relay.onLine((line) => {
          hooks.push(line);

          ignoreRejection(
            relay.writeLine('{"ok":true}'),
            'the stand-in prints the answer it got, which the test checks',
          );
        });
      },
    },
  });

  const lines: string[] = [];

  turn.onLine((line) => {
    lines.push(line);
  });

  expect({ exit: await turn.exited, lines, hooks }).toStrictEqual({
    exit: { exitCode: 0 },
    lines: ['result {"ok":true}'],
    hooks: ['{"hook":"Stop"}'],
  });
});
