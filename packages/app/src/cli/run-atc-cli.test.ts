import { expect, mock, test } from 'bun:test';
import pkg from '../../package.json';
import { runATCCLI } from './run-atc-cli';

function setupTest() {
  return {
    io: {
      runTUI: mock(() => Promise.resolve()),
      runMCP: mock(() => Promise.resolve()),
      runMCPServiceSecret: mock(() => Promise.resolve()),
      runClients: mock(() => Promise.resolve()),
      runPasskeys: mock(() => Promise.resolve()),
      runSession: mock(() => Promise.resolve()),
      runGrants: mock(() => Promise.resolve()),
      runDaemon: mock(() => Promise.resolve()),
      runDaemonID: mock(() => Promise.resolve()),
      runDaemonRestart: mock(() => Promise.resolve()),
      runDaemonRestartWorker: mock(() => Promise.resolve()),
      runBackup: mock(() => Promise.resolve()),
      runWorkspacesPrune: mock(() => Promise.resolve()),
      runEvents: mock(() => Promise.resolve()),
      runSend: mock(() => Promise.resolve()),
      runMessageGet: mock(() => Promise.resolve()),
      printCodexHooks: mock(() => Promise.resolve()),
      printGrokHooks: mock(() => Promise.resolve()),
      runHookReport: mock(() => Promise.resolve()),
      runTap: mock(() => Promise.resolve()),
      runRelayMux: mock(() => Promise.resolve()),
      runNote: mock(() => Promise.resolve()),
      runStatusline: mock(() => Promise.resolve()),
      print: mock(),
      printError: mock(),
      exit: mock(),
    },
  };
}

test.each([
  { args: [], run: 'runTUI', with: [null] },
  { args: ['--daemon', 'box'], run: 'runTUI', with: ['box'] },
  { args: ['tui', '--daemon=box'], run: 'runTUI', with: ['box'] },
  {
    args: ['mcp'],
    run: 'runMCP',
    with: [
      {
        http: false,
        host: null,
        port: null,
        publicURL: null,
        waitForDaemon: false,
        tokenFile: null,
        serviceTokenFile: null,
        allowedOrigins: [],
        daemon: null,
      },
    ],
  },
  { args: ['mcp', 'service-secret'], run: 'runMCPServiceSecret', with: [] },
  {
    args: ['mcp', '--daemon', 'box'],
    run: 'runMCP',
    with: [
      {
        http: false,
        host: null,
        port: null,
        publicURL: null,
        waitForDaemon: false,
        tokenFile: null,
        serviceTokenFile: null,
        allowedOrigins: [],
        daemon: 'box',
      },
    ],
  },
  {
    args: [
      'mcp',
      '--http',
      '--daemon=box',
      '--host',
      '0.0.0.0',
      '--port=0',
      '--public-url',
      'https://mcp.example.com',
      '--wait-for-daemon',
      '--token-file',
      'viewer-token',
      '--service-token-file',
      'service-tokens.json',
      '--allowed-origin',
      'https://panel.example.com',
      '--allowed-origin=http://localhost:5173',
    ],
    run: 'runMCP',
    with: [
      {
        http: true,
        host: '0.0.0.0',
        port: 0,
        publicURL: 'https://mcp.example.com',
        waitForDaemon: true,
        tokenFile: 'viewer-token',
        serviceTokenFile: 'service-tokens.json',
        allowedOrigins: ['https://panel.example.com', 'http://localhost:5173'],
        daemon: 'box',
      },
    ],
  },
  { args: ['auth', 'client', 'list'], run: 'runClients', with: [{ kind: 'list' }] },
  {
    args: [
      'auth',
      'client',
      'add',
      'Claude',
      '--redirect-uri',
      'https://a.example',
      '--redirect-uri=b',
    ],
    run: 'runClients',
    with: [{ kind: 'add', name: 'Claude', redirectURIs: ['https://a.example', 'b'] }],
  },
  {
    args: ['auth', 'client', 'remove', 'client-1'],
    run: 'runClients',
    with: [{ kind: 'remove', client: 'client-1' }],
  },
  { args: ['auth', 'passkey', 'list'], run: 'runPasskeys', with: [{ kind: 'list' }] },
  {
    args: ['auth', 'passkey', 'enroll'],
    run: 'runPasskeys',
    with: [{ kind: 'enroll', reset: false }],
  },
  {
    args: ['auth', 'passkey', 'enroll', '--reset'],
    run: 'runPasskeys',
    with: [{ kind: 'enroll', reset: true }],
  },
  {
    args: ['auth', 'passkey', 'remove', 'cred-1'],
    run: 'runPasskeys',
    with: [{ kind: 'remove', id: 'cred-1' }],
  },
  { args: ['session', 'rebind', 's-1'], run: 'runSession', with: ['rebind', 's-1'] },
  { args: ['session', 'adopt', 's-1'], run: 'runSession', with: ['adopt', 's-1'] },
  { args: ['auth', 'grant', 'list'], run: 'runGrants', with: [{ kind: 'list' }] },
  {
    args: ['auth', 'grant', 'remove', 'grant-1'],
    run: 'runGrants',
    with: [{ kind: 'remove', id: 'grant-1' }],
  },
  {
    args: ['auth', 'grant', 'remove', '--', '-a_b'],
    run: 'runGrants',
    with: [{ kind: 'remove', id: '-a_b' }],
  },
  {
    args: ['auth', 'grant', 'remove', '--', '--a_b'],
    run: 'runGrants',
    with: [{ kind: 'remove', id: '--a_b' }],
  },
  {
    args: ['auth', 'grant', 'remove', '-a_b'],
    run: 'runGrants',
    with: [{ kind: 'remove', id: '-a_b' }],
  },
  {
    args: ['auth', 'grant', 'remove', '-wabv'],
    run: 'runGrants',
    with: [{ kind: 'remove', id: '-wabv' }],
  },
  {
    args: ['auth', 'grant', 'remove', '-wabh'],
    run: 'runGrants',
    with: [{ kind: 'remove', id: '-wabh' }],
  },
  { args: ['daemon'], run: 'runDaemon', with: [null, null] },
  {
    args: ['daemon', '--listen', '127.0.0.1:7000', '--token-file', 'tokens'],
    run: 'runDaemon',
    with: ['127.0.0.1:7000', 'tokens'],
  },
  {
    args: ['daemon', 'serve', '--listen=127.0.0.1:7000', '--token-file=tokens'],
    run: 'runDaemon',
    with: ['127.0.0.1:7000', 'tokens'],
  },
  { args: ['daemon', 'id'], run: 'runDaemonID', with: [] },
  {
    args: ['daemon', 'restart'],
    run: 'runDaemonRestart',
    with: [{ listen: null, tokenFile: null, timeout: null, dryRun: false }],
  },
  {
    args: [
      'daemon',
      'restart',
      '--listen',
      '127.0.0.1:7000',
      '--token-file',
      'tokens',
      '--timeout',
      '30',
      '--dry-run',
    ],
    run: 'runDaemonRestart',
    with: [{ listen: '127.0.0.1:7000', tokenFile: 'tokens', timeout: '30', dryRun: true }],
  },
  {
    args: ['daemon', 'restart-worker', 'run-1'],
    run: 'runDaemonRestartWorker',
    with: [{ listen: null, tokenFile: null, timeout: null, runID: 'run-1', session: null }],
  },
  {
    args: [
      'daemon',
      'restart-worker',
      'run-1',
      '--session',
      's-1',
      '--timeout',
      '30',
      '--listen',
      '127.0.0.1:7000',
      '--token-file',
      'tokens',
    ],
    run: 'runDaemonRestartWorker',
    with: [
      {
        listen: '127.0.0.1:7000',
        tokenFile: 'tokens',
        timeout: '30',
        runID: 'run-1',
        session: 's-1',
      },
    ],
  },
  { args: ['backup', 'state.db'], run: 'runBackup', with: ['state.db'] },
  { args: ['workspaces', 'prune'], run: 'runWorkspacesPrune', with: [false] },
  { args: ['workspaces', 'prune', '--yes'], run: 'runWorkspacesPrune', with: [true] },
  { args: ['events'], run: 'runEvents', with: [false] },
  { args: ['events', '--pretty'], run: 'runEvents', with: [true] },
  { args: ['codex-hooks'], run: 'printCodexHooks', with: [] },
  { args: ['grok-hooks'], run: 'printGrokHooks', with: [] },
  { args: ['hook-report'], run: 'runHookReport', with: [''] },
  { args: ['hook-report', '--agent', 'claude'], run: 'runHookReport', with: ['claude'] },
  { args: ['hook-report', '--agent=-custom'], run: 'runHookReport', with: ['-custom'] },
  { args: ['statusline', '--agent=-custom'], run: 'runStatusline', with: ['-custom'] },
  { args: ['relay-mux', '/tmp/bridge.sock'], run: 'runRelayMux', with: ['/tmp/bridge.sock'] },
  { args: ['tap', '--session', 's-1'], run: 'runTap', with: ['s-1', false] },
  { args: ['tap', '--session=s-1', '--notices'], run: 'runTap', with: ['s-1', true] },
  {
    args: ['note', '--label', 'progress'],
    run: 'runNote',
    with: ['note', { message: '', messages: '', label: 'progress', turn: '' }],
  },
  {
    args: ['answer', '--message', 'm-1', '--messages', 'm-1,m-2', '--turn', 't-1'],
    run: 'runNote',
    with: ['answered', { message: 'm-1', messages: 'm-1,m-2', label: '', turn: 't-1' }],
  },
  {
    args: ['unanswered', '--messages', 'm-1', '--turn', 't-1', '--reason', 'stopped'],
    run: 'runNote',
    with: [
      'unanswered',
      { message: '', messages: 'm-1', label: '', turn: 't-1', reason: 'stopped' },
    ],
  },
  {
    args: [
      'send',
      'planner',
      'hello',
      '--key',
      'k-1',
      '--wait',
      '--timeout',
      '9',
      '--from',
      ' cron ',
      '--json',
    ],
    run: 'runSend',
    with: [
      {
        session: 'planner',
        text: { kind: 'literal', value: 'hello' },
        key: 'k-1',
        wait: true,
        timeoutSeconds: 9,
        from: 'cron',
        owner: false,
        daemon: null,
        json: true,
      },
    ],
  },
  {
    args: ['send', 'planner', '-', '--owner'],
    run: 'runSend',
    with: [
      {
        session: 'planner',
        text: { kind: 'stdin', explicit: true },
        key: null,
        wait: false,
        timeoutSeconds: 300,
        from: null,
        owner: true,
        daemon: null,
        json: false,
      },
    ],
  },
  {
    args: ['send', 'planner', '--daemon', 'box'],
    run: 'runSend',
    with: [
      {
        session: 'planner',
        text: { kind: 'stdin', explicit: false },
        key: null,
        wait: false,
        timeoutSeconds: 300,
        from: null,
        owner: false,
        daemon: 'box',
        json: false,
      },
    ],
  },
  {
    args: ['message', 'get', 'm-1', '--wait', '--timeout', '5', '--json'],
    run: 'runMessageGet',
    with: [{ message: 'm-1', wait: true, timeoutSeconds: 5, daemon: null, json: true }],
  },
  { args: ['statusline'], run: 'runStatusline', with: [''] },
  { args: ['statusline', '--agent', 'grok'], run: 'runStatusline', with: ['grok'] },
] as const)('it hands $args to $run with the flags it parsed', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io[row.run]).toHaveBeenCalledExactlyOnceWith(...row.with);
  expect(ctx.io.exit).not.toHaveBeenCalled();
});

test.each([
  { args: ['hook-report', '--frobnicate'] },
  { args: ['hook-report', '--agent'] },
  { args: ['statusline', '--frobnicate'] },
  { args: ['note', '--frobnicate'] },
  { args: ['answer', '--turn'] },
  { args: ['unanswered', '--frobnicate'] },
])('it exits 0 without reporting on $args, a reporter command line it refuses', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(0);
  expect(ctx.io.runHookReport).not.toHaveBeenCalled();
  expect(ctx.io.runStatusline).not.toHaveBeenCalled();
  expect(ctx.io.runNote).not.toHaveBeenCalled();
});

test.each([
  { args: ['frobnicate'], reason: 'Command not found: frobnicate' },
  { args: ['daemon', '--frobnicate'], reason: 'Unknown option: --frobnicate' },
  {
    args: ['mcp', '--port', '65536'],
    reason: "Invalid value for '--port': Integer must be <= 65535, got 65536",
  },
  { args: ['backup'], reason: "Positional argument 'path' is required" },
  { args: ['tap'], reason: "Option '--session' is required" },
  { args: ['auth', 'grant', 'remove', '-a'], reason: 'Unknown option: -a' },
  { args: ['auth', 'grant', 'remove', '--a_b'], reason: 'Unknown option: --a_b' },
  { args: ['auth', 'grant', 'remove', '-wabv', '--a_b'], reason: 'Unknown option: --a_b' },
  {
    args: ['--daemon', 'box', 'auth', 'grant', 'remove', '-wabv'],
    reason: 'Unknown option: --daemon',
  },
  { args: ['auth', 'grant', 'list', '--revoke=grant-1'], reason: 'Unknown option: --revoke' },
  { args: ['clients', 'list'], reason: 'Command not found: clients' },
  { args: ['passkeys', 'list'], reason: 'Command not found: passkeys' },
  { args: ['grants'], reason: 'Command not found: grants' },
])('it prints the usage and the reason and exits 1 on $args', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(expect.toInclude('USAGE:'));
  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith(row.reason);
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
});

test.each([
  { args: ['send'] },
  { args: ['send', 'planner', 'hi', '--timeout', 'x'] },
  { args: ['send', 'planner', 'hi', '--timeout', '5'] },
  { args: ['send', 'planner', 'hi', '--from', 'a', '--owner'] },
  { args: ['send', 'planner', 'hi', '--daemon', 'box', '--owner'] },
  { args: ['send', 'planner', 'hi', '--daemon', 'box', '--from', 'a'] },
  { args: ['send', 'planner', 'hi', '--from', '   '] },
  { args: ['send', 'planner', 'hi', '--key', ''] },
  { args: ['send', 'planner', 'hi', '--frobnicate'] },
  { args: ['message', 'get'] },
  { args: ['message', 'get', 'm-1', '--timeout', '5'] },
  { args: ['message', 'get', 'm-1', '--frobnicate'] },
])('it writes the usage to stderr and exits 2 on $args', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io.print).not.toHaveBeenCalled();
  expect(ctx.io.printError).toHaveBeenCalledTimes(2);
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(2);
  expect(ctx.io.runSend).not.toHaveBeenCalled();
  expect(ctx.io.runMessageGet).not.toHaveBeenCalled();
});

test('it lists the commands it has when the command line names one it does not', async () => {
  const ctx = setupTest();

  await runATCCLI(['auth', 'client', 'rename'], ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(
      /add --redirect-uri <redirect-uri> <name> +Add a client and print its client ID/u,
    ),
  );

  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith('Command not found: rename');
});

test('it refuses to remove a grant with no ID and exits 1', async () => {
  const ctx = setupTest();

  await runATCCLI(['auth', 'grant', 'remove'], ctx.io);

  expect(ctx.io.printError.mock.calls).toStrictEqual([
    [expect.toInclude('atc auth grant remove [OPTIONS]')],
    ["Positional argument 'id' is required"],
  ]);

  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runGrants).not.toHaveBeenCalled();
});

test.each([
  { args: ['auth', 'grant', 'remove', 'grant-1', 'grant-2'], given: 'grant-1, grant-2' },
  { args: ['auth', 'grant', 'remove', '--', 'grant-1', 'grant-2'], given: 'grant-1, grant-2' },
  { args: ['auth', 'grant', 'remove', 'grant-1', '--', '--a_b'], given: 'grant-1, --a_b' },
  { args: ['auth', 'grant', 'remove', '-wabv', '-wabh'], given: '-wabv, -wabh' },
  { args: ['auth', 'grant', 'remove', 'grant-1', '-wabv'], given: 'grant-1, -wabv' },
])('it removes no grant and exits 1 on $args, which gives two IDs', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io.printError.mock.calls).toStrictEqual([
    [expect.toInclude('atc auth grant remove [OPTIONS]')],
    [`Give one grant ID, not 2: ${row.given}`],
  ]);

  expect(ctx.io.print).not.toHaveBeenCalled();
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runGrants).not.toHaveBeenCalled();
});

test.each([
  { args: ['auth', 'grant', 'remove', '-v'] },
  { args: ['auth', 'grant', 'remove', '--version'] },
])('it prints the version and removes no grant on $args', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(pkg.version);
  expect(ctx.io.printError).not.toHaveBeenCalled();
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(0);
  expect(ctx.io.runGrants).not.toHaveBeenCalled();
});

test.each([
  { args: ['session'], usage: 'atc session [COMMANDS]' },
  { args: ['auth'], usage: 'atc auth [COMMANDS]' },
  { args: ['auth', 'client'], usage: 'atc auth client [COMMANDS]' },
  { args: ['auth', 'passkey'], usage: 'atc auth passkey [COMMANDS]' },
  { args: ['auth', 'grant'], usage: 'atc auth grant [COMMANDS]' },
])('it prints the usage and exits 1 on $args, which names no command', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(expect.toInclude(row.usage));
  expect(ctx.io.printError).toHaveBeenCalledExactlyOnceWith('No command specified.');
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(ctx.io.runClients).not.toHaveBeenCalled();
  expect(ctx.io.runPasskeys).not.toHaveBeenCalled();
  expect(ctx.io.runGrants).not.toHaveBeenCalled();
});

test.each([
  { args: ['daemon', 'restart', '--help'], usage: 'atc daemon restart [OPTIONS]' },
  { args: ['auth', '--help'], usage: 'atc auth [COMMANDS] [OPTIONS]' },
  { args: ['auth', 'client', '--help'], usage: 'atc auth client [COMMANDS] [OPTIONS]' },
  { args: ['auth', 'client', 'list', '--help'], usage: 'atc auth client list' },
  { args: ['auth', 'passkey', '--help'], usage: 'atc auth passkey [COMMANDS] [OPTIONS]' },
  { args: ['auth', 'passkey', 'enroll', '--help'], usage: 'atc auth passkey enroll [OPTIONS]' },
  { args: ['auth', 'grant', '--help'], usage: 'atc auth grant [COMMANDS] [OPTIONS]' },
  { args: ['auth', 'grant', '--help'], usage: 'remove <id> ' },
  { args: ['auth', 'grant', 'remove', '--help'], usage: 'atc auth grant remove [OPTIONS] <id>\n' },
  { args: ['auth', 'grant', 'remove', '-h'], usage: 'atc auth grant remove [OPTIONS] <id>\n' },
  {
    args: ['auth', 'grant', 'remove', '-wabv', '--help'],
    usage: 'atc auth grant remove [OPTIONS] <id>\n',
  },
])('it prints the usage of $args and exits 0', async (row) => {
  const ctx = setupTest();

  await runATCCLI(row.args, ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(expect.toInclude(row.usage));
  expect(ctx.io.printError).not.toHaveBeenCalled();
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(0);
  expect(ctx.io.runDaemonRestart).not.toHaveBeenCalled();
});

test('it prints the version and exits 0 on --version', async () => {
  const ctx = setupTest();

  await runATCCLI(['--version'], ctx.io);

  expect(ctx.io.print).toHaveBeenCalledExactlyOnceWith(pkg.version);
  expect(ctx.io.exit).toHaveBeenCalledExactlyOnceWith(0);
});
