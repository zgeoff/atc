import { expect, mock, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GATEWAY_VERSION } from '@atc/gateway/version';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import invariant from 'tiny-invariant';
import pkg from '../../package.json';
import { buildGatewayStatePaths } from './build-gateway-state-paths';
import { runGatewayCLI } from './run-gateway-cli';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-run-gateway-cli-');

  return {
    directory: temporaryDirectory.path,
    io: {
      runGateway: mock(),
      runClients: mock(),
      runPasskeys: mock(),
      print: mock(),
      printError: mock(),
      exit: mock(),
    },
  };
}

test.each([
  { before: ['--state-dir', 'flagged', 'auth', 'client', 'add'], after: [] },
  { before: ['--state-dir=flagged', 'auth', 'client', 'add'], after: [] },
  { before: ['auth', '--state-dir', 'flagged', 'client', 'add'], after: [] },
  { before: ['auth', '--state-dir=flagged', 'client', 'add'], after: [] },
  { before: ['auth', 'client', '--state-dir', 'flagged', 'add'], after: [] },
  { before: ['auth', 'client', '--state-dir=flagged', 'add'], after: [] },
  { before: ['auth', 'client', 'add'], after: ['--state-dir', 'flagged'] },
  { before: ['auth', 'client', 'add'], after: ['--state-dir=flagged'] },
])(
  'it adds a client to the state directory in $before $after over the environment',
  async (row) => {
    const ctx = setupTest();

    await runGatewayCLI(
      [
        ...row.before,
        'Claude',
        '--redirect-uri',
        'https://claude.ai/api/mcp/auth_callback',
        ...row.after,
      ],
      { ATC_GATEWAY_STATE_DIR: 'from-env' },
      ctx.io,
    );

    expect(ctx.io.runClients).toHaveBeenCalledExactlyOnceWith(
      { kind: 'add', name: 'Claude', redirectURIs: ['https://claude.ai/api/mcp/auth_callback'] },
      {
        dbPath: buildGatewayStatePaths('flagged').mcpAuthDBFile,
        command: 'atc-gateway auth client',
      },
    );
  },
);

test.each([
  { args: ['--state-dir', 'flagged', 'auth', 'client', 'list'] },
  { args: ['--state-dir=flagged', 'auth', 'client', 'list'] },
  { args: ['auth', '--state-dir', 'flagged', 'client', 'list'] },
  { args: ['auth', '--state-dir=flagged', 'client', 'list'] },
  { args: ['auth', 'client', '--state-dir', 'flagged', 'list'] },
  { args: ['auth', 'client', '--state-dir=flagged', 'list'] },
  { args: ['auth', 'client', 'list', '--state-dir', 'flagged'] },
  { args: ['auth', 'client', 'list', '--state-dir=flagged'] },
])('it lists the clients in the state directory in $args over the environment', async (row) => {
  const ctx = setupTest();

  await runGatewayCLI(row.args, { ATC_GATEWAY_STATE_DIR: 'from-env' }, ctx.io);

  expect(ctx.io.runClients).toHaveBeenCalledExactlyOnceWith(
    { kind: 'list' },
    { dbPath: buildGatewayStatePaths('flagged').mcpAuthDBFile, command: 'atc-gateway auth client' },
  );
});

test.each([
  { before: ['--state-dir', 'flagged', 'auth', 'client', 'remove'], after: [] },
  { before: ['--state-dir=flagged', 'auth', 'client', 'remove'], after: [] },
  { before: ['auth', '--state-dir', 'flagged', 'client', 'remove'], after: [] },
  { before: ['auth', '--state-dir=flagged', 'client', 'remove'], after: [] },
  { before: ['auth', 'client', '--state-dir', 'flagged', 'remove'], after: [] },
  { before: ['auth', 'client', '--state-dir=flagged', 'remove'], after: [] },
  { before: ['auth', 'client', 'remove'], after: ['--state-dir', 'flagged'] },
  { before: ['auth', 'client', 'remove'], after: ['--state-dir=flagged'] },
])(
  'it removes a client from the state directory in $before $after over the environment',
  async (row) => {
    const ctx = setupTest();

    await runGatewayCLI(
      [...row.before, 'client-1', ...row.after],
      { ATC_GATEWAY_STATE_DIR: 'from-env' },
      ctx.io,
    );

    expect(ctx.io.runClients).toHaveBeenCalledExactlyOnceWith(
      { kind: 'remove', client: 'client-1' },
      {
        dbPath: buildGatewayStatePaths('flagged').mcpAuthDBFile,
        command: 'atc-gateway auth client',
      },
    );
  },
);

test.each([
  { args: ['--state-dir', 'flagged', 'serve'] },
  { args: ['--state-dir=flagged', 'serve'] },
  { args: ['serve', '--state-dir', 'flagged'] },
  { args: ['serve', '--state-dir=flagged'] },
])('it serves from the state directory in $args over the environment', async (row) => {
  const ctx = setupTest();

  await runGatewayCLI(
    [...row.args, '--public-url', 'https://atc.example.com', '--registry', 'registry.json'],
    { ATC_GATEWAY_STATE_DIR: 'from-env' },
    ctx.io,
  );

  expect(ctx.io.runGateway).toHaveBeenCalledExactlyOnceWith(`atc-gateway/${GATEWAY_VERSION}`, {
    host: '127.0.0.1',
    port: 8414,
    publicURL: 'https://atc.example.com',
    trustForwardedFrom: [],
    registryPath: 'registry.json',
    stateDir: 'flagged',
    serviceTokenFile: null,
  });
});

test('it exits 1 when it serves with no state directory', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    ['serve', '--public-url', 'https://atc.example.com', '--registry', 'registry.json'],
    {},
    ctx.io,
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(
    'atc-gateway: give --state-dir or set ATC_GATEWAY_STATE_DIR',
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runGateway).not.toHaveBeenCalled();
});

test('it exits 1 on two state directories that differ', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    [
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
    {},
    ctx.io,
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(
    "atc-gateway: --state-dir gives different directories: 'first', 'second'",
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
});

test('it exits 1 when a flag takes the state directory flag as its value', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    ['auth', 'client', 'add', 'Claude', '--redirect-uri', '--state-dir', 'flagged'],
    { ATC_GATEWAY_STATE_DIR: 'from-env' },
    ctx.io,
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(
    "Option '--redirect-uri' requires a value",
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
});

test('it exits 1 on a flag it does not know at the root', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    [
      '--stat-dir=flagged',
      'auth',
      'client',
      'add',
      'Claude',
      '--redirect-uri',
      'https://claude.ai/api/mcp/auth_callback',
    ],
    { ATC_GATEWAY_STATE_DIR: 'from-env' },
    ctx.io,
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith('Unknown option: --stat-dir');
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
});

test('it exits 1 on a port it cannot parse', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    [
      'serve',
      '--port',
      'abc',
      '--public-url',
      'https://atc.example.com',
      '--registry',
      'registry.json',
      '--state-dir',
      'flagged',
    ],
    {},
    ctx.io,
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(
    "Invalid value for '--port': Expected an integer, got 'abc'",
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runGateway).not.toHaveBeenCalled();
});

test('it serves on port 0 for the kernel to pick a free port', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    [
      'serve',
      '--port',
      '0',
      '--public-url',
      'https://atc.example.com',
      '--registry',
      'registry.json',
      '--state-dir',
      'flagged',
    ],
    {},
    ctx.io,
  );

  expect(ctx.io.runGateway).toHaveBeenCalledExactlyOnceWith(`atc-gateway/${GATEWAY_VERSION}`, {
    host: '127.0.0.1',
    port: 0,
    publicURL: 'https://atc.example.com',
    trustForwardedFrom: [],
    registryPath: 'registry.json',
    stateDir: 'flagged',
    serviceTokenFile: null,
  });
});

test('it serves trusting every proxy address that --trust-forwarded-from repeats', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    [
      'serve',
      '--public-url',
      'https://atc.example.com',
      '--registry',
      'registry.json',
      '--state-dir',
      'flagged',
      '--trust-forwarded-from',
      '127.0.0.1',
      '--trust-forwarded-from',
      '::1',
    ],
    {},
    ctx.io,
  );

  expect(ctx.io.runGateway).toHaveBeenCalledExactlyOnceWith(`atc-gateway/${GATEWAY_VERSION}`, {
    host: '127.0.0.1',
    port: 8414,
    publicURL: 'https://atc.example.com',
    trustForwardedFrom: ['127.0.0.1', '::1'],
    registryPath: 'registry.json',
    stateDir: 'flagged',
    serviceTokenFile: null,
  });
});

test('it serves with the service token file that --service-token-file names', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    [
      'serve',
      '--public-url',
      'https://atc.example.com',
      '--registry',
      'registry.json',
      '--state-dir',
      'flagged',
      '--service-token-file',
      'service-tokens.json',
    ],
    {},
    ctx.io,
  );

  expect(ctx.io.runGateway).toHaveBeenCalledExactlyOnceWith(`atc-gateway/${GATEWAY_VERSION}`, {
    host: '127.0.0.1',
    port: 8414,
    publicURL: 'https://atc.example.com',
    trustForwardedFrom: [],
    registryPath: 'registry.json',
    stateDir: 'flagged',
    serviceTokenFile: 'service-tokens.json',
  });
});

test.each([
  { args: ['auth', 'client', 'list'] },
  {
    args: [
      'auth',
      'client',
      'add',
      'Claude',
      '--redirect-uri',
      'https://claude.ai/api/mcp/auth_callback',
    ],
  },
  { args: ['auth', 'client', 'remove', 'client-1'] },
])('it exits 1 on $args with no state directory', async (row) => {
  const ctx = setupTest();

  await runGatewayCLI(row.args, {}, ctx.io);

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(
    'atc-gateway: give --state-dir or set ATC_GATEWAY_STATE_DIR',
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
});

test('it prints the usage of the command --help follows and exits 0', async () => {
  const ctx = setupTest();

  await runGatewayCLI(['--state-dir', 'flagged', 'auth', 'client', 'add', '--help'], {}, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(
    expect.toInclude('atc-gateway auth client add [OPTIONS] --redirect-uri <redirect-uri> <name>'),
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(0);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
});

test.each([
  { args: ['auth', '--help'], usage: 'atc-gateway auth [COMMANDS] [OPTIONS]' },
  { args: ['auth', 'client', '--help'], usage: 'atc-gateway auth client [COMMANDS] [OPTIONS]' },
  { args: ['auth', 'passkey', '--help'], usage: 'atc-gateway auth passkey [COMMANDS] [OPTIONS]' },
  { args: ['auth', 'passkey', 'enroll', '--help'], usage: 'atc-gateway auth passkey enroll' },
])('it prints the usage of $args and exits 0', async (row) => {
  const ctx = setupTest();

  await runGatewayCLI(row.args, {}, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(expect.toInclude(row.usage));
  expect(ctx.io.printError).not.toHaveBeenCalled();
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(0);
});

test('it prints the usage and the reason and exits 1 on a missing required flag', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    ['--state-dir', 'flagged', 'serve', '--registry', 'registry.json'],
    {},
    ctx.io,
  );

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(
    expect.toInclude('atc-gateway serve [OPTIONS]'),
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith("Option '--public-url' is required");
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runGateway).not.toHaveBeenCalled();
});

test.each([
  { args: ['auth', 'passkey', 'list'], action: { kind: 'list' } },
  { args: ['auth', 'passkey', 'enroll'], action: { kind: 'enroll', reset: false } },
  { args: ['auth', 'passkey', 'enroll', '--reset'], action: { kind: 'enroll', reset: true } },
  { args: ['auth', 'passkey', 'remove', 'cred-1'], action: { kind: 'remove', id: 'cred-1' } },
])('it hands $args to the passkey command for the state directory', async (row) => {
  const ctx = setupTest();

  await runGatewayCLI([...row.args, '--state-dir', 'flagged'], {}, ctx.io);

  expect(ctx.io.runPasskeys).toHaveBeenCalledExactlyOnceWith(row.action, {
    dbPath: buildGatewayStatePaths('flagged').mcpAuthDBFile,
    command: 'atc-gateway auth passkey',
  });
});

test('it adds a client with every redirect URI, in order, in either flag form', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    [
      'auth',
      'client',
      'add',
      'Claude',
      '--redirect-uri',
      'https://claude.ai/api/mcp/auth_callback',
      '--redirect-uri=https://claude.com/api/mcp/auth_callback',
      '--state-dir',
      'flagged',
    ],
    {},
    ctx.io,
  );

  expect(ctx.io.runClients).toHaveBeenCalledExactlyOnceWith(
    {
      kind: 'add',
      name: 'Claude',
      redirectURIs: [
        'https://claude.ai/api/mcp/auth_callback',
        'https://claude.com/api/mcp/auth_callback',
      ],
    },
    { dbPath: buildGatewayStatePaths('flagged').mcpAuthDBFile, command: 'atc-gateway auth client' },
  );
});

test('it exits 1 on an empty state directory flag', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    ['auth', 'client', 'list', '--state-dir='],
    { ATC_GATEWAY_STATE_DIR: 'from-env' },
    ctx.io,
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(
    'atc-gateway: --state-dir needs a value; write --state-dir=<value>',
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
});

test.each([
  { args: [], usage: 'atc-gateway [COMMANDS]' },
  { args: ['--state-dir', 'flagged'], usage: 'atc-gateway [COMMANDS]' },
  { args: ['auth'], usage: 'atc-gateway auth [COMMANDS]' },
  { args: ['auth', '--state-dir', 'flagged'], usage: 'atc-gateway auth [COMMANDS]' },
  { args: ['auth', 'client'], usage: 'atc-gateway auth client [COMMANDS]' },
  {
    args: ['auth', 'client', '--state-dir', 'flagged'],
    usage: 'atc-gateway auth client [COMMANDS]',
  },
  { args: ['auth', 'passkey'], usage: 'atc-gateway auth passkey [COMMANDS]' },
])('it prints the usage and exits 1 on $args, which names no command', async (row) => {
  const ctx = setupTest();

  await runGatewayCLI(row.args, {}, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(expect.toInclude(row.usage));
  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith('No command specified.');
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
  expect(ctx.io.runPasskeys).not.toHaveBeenCalled();
});

test.each([
  { args: ['auth', 'client', 'rename', '--state-dir', 'flagged'], unknown: 'rename' },
  { args: ['auth', 'grant', 'list', '--state-dir', 'flagged'], unknown: 'grant' },
  { args: ['clients', 'list', '--state-dir', 'flagged'], unknown: 'clients' },
])('it exits 1 on $args, which names a command it does not know', async (row) => {
  const ctx = setupTest();

  await runGatewayCLI(row.args, {}, ctx.io);

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(`Command not found: ${row.unknown}`);
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
});

test('it reports the gateway manifest version, not the app manifest version, in --version and serve by default', async () => {
  const ctx = setupTest();
  const preload = join(ctx.directory, 'gateway-manifest.ts');
  const script = join(ctx.directory, 'run.ts');

  // Bun's plugin json loader refuses this content, so the manifest loads as a js module.
  writeFileSync(
    preload,
    [
      'Bun.plugin({',
      "  name: 'gateway-manifest',",
      '  setup(build) {',
      String.raw`    build.onLoad({ filter: /packages[/\\]gateway[/\\]package\.json$/ }, () => ({`,
      `      contents: "export default { name: '@atc/gateway', version: '0.0.0-gateway-test' };",`,
      "      loader: 'js',",
      '    }));',
      '  },',
      '});',
      '',
    ].join('\n'),
  );

  writeFileSync(
    script,
    [
      `import { runGatewayCLI } from ${JSON.stringify(join(import.meta.dir, 'run-gateway-cli.ts'))};`,
      'const lines = [];',
      'const io = {',
      '  runGateway: async (build) => { lines.push(build); },',
      '  runClients: async () => {},',
      '  runPasskeys: async () => {},',
      '  print: (line) => { lines.push(line); },',
      '  printError: (line) => { lines.push(line); },',
      '  exit: () => {},',
      '};',
      "await runGatewayCLI(['--version'], {}, io);",
      "await runGatewayCLI(['serve', '--public-url', 'https://atc.example.com', '--registry', 'registry.json', '--state-dir', 'state'], {}, io);",
      'console.log(JSON.stringify(lines));',
      '',
    ].join('\n'),
  );

  invariant(
    pkg.version !== '0.0.0-gateway-test',
    'the app manifest must hold another version than the fake gateway version',
  );

  const ran = await run(['bun', '--preload', preload, script], { cwd: ctx.directory });

  expect({ exitCode: ran.exitCode, stdout: ran.stdout }).toStrictEqual({
    exitCode: 0,
    stdout: '["0.0.0-gateway-test","atc-gateway/0.0.0-gateway-test"]\n',
  });
});

test('it prints the version it is given, not the app package version, on --version', async () => {
  const ctx = setupTest();

  await runGatewayCLI(['--version'], {}, ctx.io, '0.0.0-gateway-test');

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith('0.0.0-gateway-test');
});

test('it serves under the build of the version it is given, not the app package version', async () => {
  const ctx = setupTest();

  await runGatewayCLI(
    ['serve', '--public-url', 'https://atc.example.com', '--registry', 'registry.json'],
    { ATC_GATEWAY_STATE_DIR: 'from-env' },
    ctx.io,
    '0.0.0-gateway-test',
  );

  expect(ctx.io.runGateway).toHaveBeenCalledExactlyOnceWith('atc-gateway/0.0.0-gateway-test', {
    host: '127.0.0.1',
    port: 8414,
    publicURL: 'https://atc.example.com',
    trustForwardedFrom: [],
    registryPath: 'registry.json',
    stateDir: 'from-env',
    serviceTokenFile: null,
  });
});

test("it prints the gateway package's version and exits 0 on --version", async () => {
  const ctx = setupTest();

  await runGatewayCLI(['--version'], {}, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(GATEWAY_VERSION);
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(0);
});

test('it exits 1 when it enrolls a passkey with no state directory', async () => {
  const ctx = setupTest();

  await runGatewayCLI(['auth', 'passkey', 'enroll'], {}, ctx.io);

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(
    'atc-gateway: give --state-dir or set ATC_GATEWAY_STATE_DIR',
  );

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runPasskeys).not.toHaveBeenCalled();
});
