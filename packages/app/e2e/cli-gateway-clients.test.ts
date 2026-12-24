import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveGatewayCommand } from '@atc/core/test-utils/resolve-gateway-command';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import invariant from 'tiny-invariant';
import { runClients } from '../src/auth/run-clients';
import { buildGatewayStatePaths } from '../src/gateway/build-gateway-state-paths';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-gateway-bin-');

  return {
    directory: temporaryDirectory.path,
    command: resolveGatewayCommand(process.env['ATC_GATEWAY_BIN']),

    // Bun's transpiler cache would write under HOME when the source entry runs.
    env: {
      PATH: process.env['PATH'] ?? '',

      HOME: join(temporaryDirectory.path, 'home'),
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
    },
  };
}

test('it adds a client in a state directory relative to where it runs over the environment', async () => {
  const ctx = setupTest();

  const added = await run(
    [
      ...ctx.command,
      '--state-dir',
      'flagged',
      'auth',
      'client',
      'add',
      'Claude',
      '--redirect-uri',
      'https://claude.ai/api/mcp/auth_callback',
    ],
    { cwd: ctx.directory, env: { ...ctx.env, ATC_GATEWAY_STATE_DIR: 'from-env' } },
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

  expect(readdirSync(ctx.directory)).toStrictEqual(['flagged']);

  const statePaths = buildGatewayStatePaths(join(ctx.directory, 'flagged'));

  expect(existsSync(statePaths.mcpAuthDBFile)).toBeTrue();
});

test('it lists the clients of a state directory relative to where it runs', async () => {
  const ctx = setupTest();
  const printed: string[] = [];

  await runClients(
    { kind: 'add', name: 'Claude', redirectURIs: ['https://claude.ai/api/mcp/auth_callback'] },
    {
      dbPath: buildGatewayStatePaths(join(ctx.directory, 'flagged')).mcpAuthDBFile,
      command: 'atc-gateway auth client',
    },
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

  const listed = await run([...ctx.command, 'auth', 'client', 'list', '--state-dir=flagged'], {
    cwd: ctx.directory,
    env: ctx.env,
  });

  expect({
    exitCode: listed.exitCode,
    stdout: listed.stdout,
    stderr: listed.stderr,
  }).toStrictEqual({
    exitCode: 0,
    stdout: `${clientID}  Claude  https://claude.ai/api/mcp/auth_callback\n`,
    stderr: '',
  });
});

test('it removes a client from a state directory relative to where it runs', async () => {
  const ctx = setupTest();
  const printed: string[] = [];

  await runClients(
    { kind: 'add', name: 'Claude', redirectURIs: ['https://claude.ai/api/mcp/auth_callback'] },
    {
      dbPath: buildGatewayStatePaths(join(ctx.directory, 'flagged')).mcpAuthDBFile,
      command: 'atc-gateway auth client',
    },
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

  const removed = await run(
    [...ctx.command, 'auth', 'client', 'remove', clientID, '--state-dir', 'flagged'],
    { cwd: ctx.directory, env: ctx.env },
  );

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

test('it lists no clients and how to add one in a state directory with none', async () => {
  const ctx = setupTest();

  const listed = await run([...ctx.command, 'auth', 'client', 'list', '--state-dir=flagged'], {
    cwd: ctx.directory,
    env: ctx.env,
  });

  expect({
    exitCode: listed.exitCode,
    stdout: listed.stdout,
    stderr: listed.stderr,
  }).toStrictEqual({
    exitCode: 0,
    stdout: 'No clients. Add one with: atc-gateway auth client add <name> --redirect-uri <uri>\n',
    stderr: '',
  });
});

test('it exits 1 on two state directories that differ', async () => {
  const ctx = setupTest();

  const added = await run(
    [
      ...ctx.command,
      '--state-dir=first',
      'auth',
      'client',
      'add',
      'Claude',
      '--redirect-uri',
      'https://claude.ai/api/mcp/auth_callback',
      '--state-dir',
      'second',
    ],
    { cwd: ctx.directory, env: ctx.env },
  );

  expect({
    exitCode: added.exitCode,
    stdout: added.stdout,
    stderr: added.stderr,
  }).toStrictEqual({
    exitCode: 1,
    stdout: '',
    stderr: "atc-gateway: --state-dir gives different directories: 'first', 'second'\n",
  });

  expect(readdirSync(ctx.directory)).toStrictEqual([]);
});
