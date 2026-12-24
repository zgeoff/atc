import { expect, test } from 'bun:test';
import { resolvePaths } from '@atc/config';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import invariant from 'tiny-invariant';
import { runClients } from '../src/auth/run-clients';

function setupTest() {
  const home = createTempDir('atc-e2e-clients-');

  return {
    atc: resolveATCCommand(),
    env: { PATH: process.env['PATH'] ?? '', HOME: home.path },
    dbPath: resolvePaths({ HOME: home.path }).mcpAuthDBFile,
  };
}

test('it adds a client through atc auth client and prints its client ID', async () => {
  const ctx = setupTest();

  const added = await run(
    [
      ...ctx.atc,
      'auth',
      'client',
      'add',
      'Claude',
      '--redirect-uri',
      'https://claude.ai/api/mcp/auth_callback',
      '--redirect-uri=https://claude.com/api/mcp/auth_callback',
    ],
    { env: ctx.env },
  );

  expect({
    exitCode: added.exitCode,
    stdout: added.stdout,
    stderr: added.stderr,
  }).toStrictEqual({
    exitCode: 0,
    stdout: expect.stringMatching(/^Added Claude\. Its client ID is \w+\n$/u),
    stderr: '',
  });
});

test('it lists a client with every redirect URI it was given through atc auth client', async () => {
  const ctx = setupTest();
  const printed: string[] = [];

  await runClients(
    {
      kind: 'add',
      name: 'Claude',
      redirectURIs: [
        'https://claude.ai/api/mcp/auth_callback',
        'https://claude.com/api/mcp/auth_callback',
      ],
    },
    { dbPath: ctx.dbPath, command: 'atc auth client' },
    {
      print: (line) => {
        printed.push(line);
      },
      printError: () => {},
      setExitCode: () => {},
      exit: () => {},
    },
  );

  const clientID = /client ID is (?<id>\w+)/u.exec(printed.join('\n'))?.groups?.['id'];

  invariant(clientID !== undefined, `no client ID in: ${printed.join('\n')}`);

  const listed = await run([...ctx.atc, 'auth', 'client', 'list'], { env: ctx.env });

  expect({
    exitCode: listed.exitCode,
    stdout: listed.stdout,
    stderr: listed.stderr,
  }).toStrictEqual({
    exitCode: 0,
    stdout: `${clientID}  Claude  https://claude.ai/api/mcp/auth_callback https://claude.com/api/mcp/auth_callback\n`,
    stderr: '',
  });
});

test('it removes a client through atc auth client', async () => {
  const ctx = setupTest();
  const printed: string[] = [];

  await runClients(
    { kind: 'add', name: 'Claude', redirectURIs: ['https://claude.ai/api/mcp/auth_callback'] },
    { dbPath: ctx.dbPath, command: 'atc auth client' },
    {
      print: (line) => {
        printed.push(line);
      },
      printError: () => {},
      setExitCode: () => {},
      exit: () => {},
    },
  );

  const clientID = /client ID is (?<id>\w+)/u.exec(printed.join('\n'))?.groups?.['id'];

  invariant(clientID !== undefined, `no client ID in: ${printed.join('\n')}`);

  const removed = await run([...ctx.atc, 'auth', 'client', 'remove', clientID], { env: ctx.env });

  expect({
    exitCode: removed.exitCode,
    stdout: removed.stdout,
    stderr: removed.stderr,
  }).toStrictEqual({
    exitCode: 0,
    stdout: `Removed client ${clientID} and revoked every grant it held\n`,
    stderr: '',
  });
});
