import { expect, mock, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseConfig } from '@atc/config';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { readJSONRecord } from '@atc/core/test-utils/read-json-record';
import { buildGuestSessionDirectory } from '@atc/daemon';
import { buildStubBrokeredAgentAdapter } from '@atc/daemon/test-utils/build-stub-brokered-agent-adapter';
import { buildStubGH } from '@atc/daemon/test-utils/build-stub-gh';
import { buildReporterSocketBase, createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { createLocalPTYProvider } from '@atc/execution-local';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { buildGuestSettingsPath, createClaudeAdapter } from '@atc/harness-claude';
import { startInProcessMCP } from '@atc/mcp/test-utils/start-in-process-mcp';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { createDaemonClient } from '@atc/protocol/client';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { createHostServices } from '../daemon/create-host-services';
import { SHIPPED_HARNESS_PLUGINS } from '../plugins/shipped-harness-plugins';
import { buildLocalTarget } from '../test-utils/build-local-target';
import { createStubGuestCLIs } from '../test-utils/create-stub-guest-clis';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { runSessionAction } from './run-session-action';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-access-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const guestDir = join(temporaryDirectory.path, 'g');
  const port = createStubImpPort();
  const ghCalls = join(temporaryDirectory.path, 'gh-calls.log');
  const tokenFile = join(temporaryDirectory.path, 'gateway-token');

  writeFileSync(tokenFile, `${'a'.repeat(32)}\n`);

  const gh = createStubBin(temporaryDirectory.path, 'gh', {
    script: buildStubGH({ argvFile: ghCalls, replies: { api: { exitCode: 1 } } }),
  });

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { bin: clis.claude } } });

  const daemon = await startTestDaemon({
    prefix: 'atc-access-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      ghBin: gh.path,
      principals: new Map([['gw', ['box']]]),
      listen: { host: '127.0.0.1', port: 0, tokenFile },
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            port,
            { guestDir, guestATC: clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
        buildLocalTarget(),
      ],
      defaultTarget: 'box',
    }),
  });

  const buildBridgeSocket = (session: string) =>
    `${buildReporterSocketBase(guestDir, session)}.sock`;

  const openSessionMCP = (session: string) =>
    startInProcessMCP({
      socketPath: buildBridgeSocket(session),
      build: daemon.build,
      callerSessionID: session,
    });

  return {
    daemon,
    port,
    guestDir,
    buildBridgeSocket,
    openSessionMCP,
    readGHCalls: () => (existsSync(ghCalls) ? readFileSync(ghCalls, 'utf8') : ''),
  };
}

test('it prints the new revision, the adopt command and the sessions pending a restart after a rebind', async () => {
  const temporaryDirectory = createTempDir('atc-session-action-');
  const port = createStubImpPort();

  const provider = createImpProvider(
    port,
    { guestDir: join(temporaryDirectory.path, 'g'), rebindChangedAuth: false },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    provider.dispose();
  });

  const ctx = { directory: temporaryDirectory.path, port, provider };
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-session-action-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: createLocalPTYProvider(),
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const io = { print: mock(), printError: mock() };

  const code = await runSessionAction(daemon.client, {
    action: 'rebind',
    session: id,
    size: { cols: 80, rows: 24 },
    io,
  });

  expect(code).toBe(0);

  expect(io.print.mock.calls).toStrictEqual([
    [`rebound the host of session ${id} at revision 2; start it with: atc session adopt ${id}`],
    [
      `these sessions keep an older revision's settings until their next launch: ${id}; stop a running one, then atc session adopt <session_id>`,
    ],
  ]);

  expect(io.printError).not.toHaveBeenCalled();
});

test('it starts the terminal of a session whose host is rebound', async () => {
  const temporaryDirectory = createTempDir('atc-session-action-');
  const port = createStubImpPort();

  const provider = createImpProvider(
    port,
    { guestDir: join(temporaryDirectory.path, 'g'), rebindChangedAuth: false },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    provider.dispose();
  });

  const ctx = { directory: temporaryDirectory.path, port, provider };
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-session-action-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: createLocalPTYProvider(),
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.auth.rebind', { session: id });

  const io = { print: mock(), printError: mock() };

  const code = await runSessionAction(daemon.client, {
    action: 'adopt',
    session: id,
    size: { cols: 80, rows: 24 },
    io,
  });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  expect(code).toBe(0);
  expect(io.print).toHaveBeenCalledExactlyOnceWith(`started a terminal for session ${id}`);
  expect(getRecord(got, 'session')).toMatchObject({ mode: 'pty', alive: true });
});

test('it prints the refusal with its code and exits 1 when the host still needs a rebind', async () => {
  const temporaryDirectory = createTempDir('atc-session-action-');
  const port = createStubImpPort();

  const provider = createImpProvider(
    port,
    { guestDir: join(temporaryDirectory.path, 'g'), rebindChangedAuth: false },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    provider.dispose();
  });

  const ctx = { directory: temporaryDirectory.path, port, provider };
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-session-action-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: createLocalPTYProvider(),
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const io = { print: mock(), printError: mock() };

  const code = await runSessionAction(daemon.client, {
    action: 'adopt',
    session: id,
    size: { cols: 80, rows: 24 },
    io,
  });

  expect(code).toBe(1);

  expect(io.printError).toHaveBeenCalledExactlyOnceWith(
    `atc session adopt: auth_rebind_required: the auth profiles host ${id} uses changed since it was bound; rebind it to adopt them`,
  );

  expect(io.print).not.toHaveBeenCalled();
});

test('it lets a session spawned with atc access spawn a sub-session, message it and read its notes', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'message', 'spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);
  const worker = await mcp.spawnSession({ cwd: ctx.daemon.directory, name: 'worker' });

  await ctx.daemon.client.sendRequest('session.input', {
    session: worker,
    data: `tap ${join(ctx.daemon.directory, 'tap.log')}\r`,
  });

  await ctx.daemon.client.sendRequest('session.input', {
    session: worker,
    data: 'note half the files are done\r',
  });

  await waitFor(async () => {
    const sent = await mcp.sendToolCall('atc_message_send', {
      session: worker,
      text: 'carry on',
    });

    expect(sent.isError).toBeUndefined();
  });

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({ id: worker, parent: holder });

  await waitFor(async () => {
    const events = await mcp.sendToolCall('atc_events_read', { session: worker });

    expect(events.structured?.['events']).toPartiallyContain({
      kind: 'note',
      text: 'half the files are done',
    });
  });
});

test('it gives a session spawned with atc access an atc MCP server in its guest config', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['read'],
  });

  const directory = join(ctx.guestDir, 'sessions', String(getRecord(spawned, 'session')['id']));
  const mcpConfig: unknown = JSON.parse(readFileSync(join(directory, 'mcp.json'), 'utf8'));

  expect(mcpConfig).toStrictEqual({
    mcpServers: {
      atc: { type: 'stdio', command: join(ctx.guestDir, 'bin', 'atc'), args: ['mcp'] },
    },
  });

  const mcpConfigPath = join(directory, 'mcp.json');

  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([
    expect.objectContaining({ argv: expect.arrayContaining(['--mcp-config', mcpConfigPath]) }),
  ]);
});

test('it gives a session spawned without atc access no atc MCP server and closes a client connection on its bridge', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const session = String(getRecord(spawned, 'session')['id']);
  const directory = join(ctx.guestDir, 'sessions', session);
  const client = createDaemonClient(ctx.buildBridgeSocket(session));

  registerTestCleanup(() => {
    client.stop();
  });

  await expect(client.sendHello(ctx.daemon.build, { session })).rejects.toThrow();

  expect(existsSync(join(directory, 'mcp.json'))).toBe(false);

  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start');

  expect(ctx.port.sessionRequests).toHaveLength(1);
  expect(request.argv).not.toContain('--mcp-config');
});

test('it refuses a session with atc access a session outside its subtree and its parent', async () => {
  const ctx = await setupTest();

  const other = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    name: 'bystander',
    cols: 80,
    rows: 24,
  });

  const bystander = String(getRecord(other, 'session')['id']);

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'message', 'spawn', 'kill'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);
  const read = await mcp.sendToolCall('atc_session_get', { session: bystander });
  const sent = await mcp.sendToolCall('atc_message_send', { session: bystander, text: 'hello' });
  const stopped = await mcp.sendToolCall('atc_session_stop', { session: bystander });
  const listed = await mcp.sendToolCall('atc_sessions_list', {});

  expect(read.text).toStartWith('no_such_session');
  expect(sent.text).toStartWith('no_such_session');
  expect(stopped.text).toStartWith('no_such_session');
  expect(listed.structured?.['sessions']).toStrictEqual([expect.objectContaining({ id: holder })]);
});

test('it lets a session with atc access message its parent and nothing more', async () => {
  const ctx = await setupTest();

  const parentSpawn = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    name: 'coordinator',
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'message'],
  });

  const parent = String(getRecord(parentSpawn, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: parent,
    data: `tap ${join(ctx.daemon.directory, 'tap.log')}\r`,
  });

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    parent,
    atcAccess: ['read', 'message'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);

  await waitFor(async () => {
    const sent = await mcp.sendToolCall('atc_message_send', { session: parent, text: 'done' });

    expect(sent.isError).toBeUndefined();
  });

  const read = await mcp.sendToolCall('atc_session_get', { session: parent });
  const renamed = await mcp.sendToolCall('atc_session_update', { session: parent, name: 'x' });

  expect(read.text).toStartWith('no_such_session');
  expect(renamed.text).toStartWith('no_such_session');
});

test('it lets a sub-session with atc access reach the sessions it spawns beside it but not its siblings', async () => {
  const ctx = await setupTest();

  const parentSpawn = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    name: 'coordinator',
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'spawn'],
  });

  const parent = String(getRecord(parentSpawn, 'session')['id']);

  const siblingSpawn = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    name: 'sibling',
    cols: 80,
    rows: 24,
    parent,
  });

  const sibling = String(getRecord(siblingSpawn, 'session')['id']);

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    parent,
    atcAccess: ['read', 'spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);
  const worker = await mcp.spawnSession({ cwd: ctx.daemon.directory, name: 'worker' });
  const listed = await mcp.sendToolCall('atc_sessions_list', {});

  expect(listed.structured?.['sessions']).toIncludeSameMembers([
    expect.objectContaining({ id: holder, parent }),
    expect.objectContaining({ id: worker, parent }),
  ]);

  expect(listed.structured?.['sessions']).not.toPartiallyContain({ id: sibling });
});

test('it keeps a sub-session with atc access reaching the sessions it spawned beside it after a daemon restart', async () => {
  const ctx = await setupTest();

  const parentSpawn = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    name: 'coordinator',
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'spawn'],
  });

  const parent = String(getRecord(parentSpawn, 'session')['id']);

  const siblingSpawn = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    name: 'sibling',
    cols: 80,
    rows: 24,
    parent,
  });

  const sibling = String(getRecord(siblingSpawn, 'session')['id']);

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    parent,
    atcAccess: ['read', 'spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const before = await ctx.openSessionMCP(holder);
  const worker = await before.spawnSession({ cwd: ctx.daemon.directory, name: 'worker' });

  await ctx.daemon.client.sendRequest('session.input', {
    session: holder,
    data: 'start conversation-holder\r',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.get', { session: holder });

    expect(read).toMatchObject({ session: { agentSessionID: 'conversation-holder' } });
  });

  await ctx.daemon.restart();
  await ctx.daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const after = await ctx.openSessionMCP(holder);

  await waitFor(async () => {
    const listed = await after.sendToolCall('atc_sessions_list', {});

    expect(listed.structured?.['sessions']).toIncludeSameMembers([
      expect.objectContaining({ id: holder, parent }),
      expect.objectContaining({ id: worker, parent }),
    ]);
  });

  const listed = await after.sendToolCall('atc_sessions_list', {});

  expect(listed.structured?.['sessions']).not.toPartiallyContain({ id: sibling });
});

test("it keeps a session's atc access across a daemon restart", async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['read'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: holder,
    data: 'start conversation-restored\r',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.get', { session: holder });

    expect(read).toMatchObject({ session: { agentSessionID: 'conversation-restored' } });
  });

  await ctx.daemon.restart();
  await ctx.daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const mcp = await ctx.openSessionMCP(holder);

  await waitFor(async () => {
    const listed = await mcp.sendToolCall('atc_sessions_list', {});

    expect(listed.structured?.['sessions']).toStrictEqual([
      expect.objectContaining({ id: holder }),
    ]);
  });
});

test('it lets a session with kill stop its sub-session but never itself', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn', 'kill'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);
  const worker = await mcp.spawnSession({ cwd: ctx.daemon.directory, name: 'worker' });
  const own = await mcp.sendToolCall('atc_session_stop', { session: holder });
  const sub = await mcp.sendToolCall('atc_session_stop', { session: worker });

  expect(own.text).toStartWith('no_such_session');
  expect(sub.isError).toBeUndefined();
});

test('it refuses a session without kill or widen each tool that stops, forgets, rebinds or widens its sub-session', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'message', 'spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);
  const worker = await mcp.spawnSession({ cwd: ctx.daemon.directory, name: 'worker' });

  const results = await Promise.all([
    mcp.sendToolCall('atc_session_stop', { session: worker }),
    mcp.sendToolCall('atc_session_forget', { session: worker }),
    mcp.sendToolCall('atc_session_auth_rebind', { session: worker }),
    mcp.sendToolCall('atc_session_scope_add', {
      session: worker,
      scope: { branches: [{ name: 'main' }] },
    }),
  ]);

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(results.map((result) => result.text.split(':')[0])).toStrictEqual([
    'unauthorized',
    'unauthorized',
    'unauthorized',
    'unauthorized',
  ]);

  expect(listed['sessions']).toPartiallyContain({ id: worker, state: 'working' });
});

test("it refuses a session with kill but no widen an addition to its sub-session's scope", async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn', 'kill'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);
  const worker = await mcp.spawnSession({ cwd: ctx.daemon.directory, name: 'worker' });

  const added = await mcp.sendToolCall('atc_session_scope_add', {
    session: worker,
    scope: { branches: [{ name: 'main' }] },
  });

  expect(added.text).toBe(
    `unauthorized: session.scope.add needs atc scope widen, which session '${holder}' does not hold; ask the owner to start a new session with widen in its atcAccess`,
  );
});

test('it refuses a session with widen an addition to its own scope', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['widen'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);

  const added = await mcp.sendToolCall('atc_session_scope_add', {
    session: holder,
    scope: { branches: [{ name: 'main' }] },
  });

  expect(added.text).toBe(
    `unauthorized: session '${holder}' cannot add to the scope of session '${holder}': a session never widens its own scope or that of a session above it`,
  );
});

test("it lets a session with widen alone add to its sub-session's scope", async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['widen'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const fixture = await createGitFixture({ prefix: 'atc-access-scope-' });

  const child = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: fixture.work,
    cols: 80,
    rows: 24,
    parent: holder,
  });

  const worker = String(getRecord(child, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);

  const added = await mcp.sendToolCall('atc_session_scope_add', {
    session: worker,
    scope: { branches: [{ name: 'main' }] },
  });

  expect(added.structured).toMatchObject({
    record: { session: worker, scope: { branches: [{ name: 'main', repo: fixture.work }] } },
  });
});

test('it refuses a spawn from a session with atc access that resumes an agent session out of its reach', async () => {
  const ctx = await setupTest();

  const other = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const otherID = String(getRecord(other, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: otherID,
    data: 'start conversation-elsewhere\r',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.get', { session: otherID });

    expect(read).toMatchObject({ session: { agentSessionID: 'conversation-elsewhere' } });
  });

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);
  const client = createDaemonClient(ctx.buildBridgeSocket(holder));

  registerTestCleanup(() => {
    client.stop();
  });

  await client.sendHello(ctx.daemon.build, {});

  await expect(
    client.sendRequest('session.spawn', {
      cwd: ctx.daemon.directory,
      cols: 80,
      rows: 24,
      resume: 'conversation-elsewhere',
    }),
  ).rejects.toMatchObject({ code: 'unauthorized' });
});

test('it refuses a spawn from a session with atc access that resumes the latest agent session', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);
  const client = createDaemonClient(ctx.buildBridgeSocket(holder));

  registerTestCleanup(() => {
    client.stop();
  });

  await client.sendHello(ctx.daemon.build, {});

  await expect(
    client.sendRequest('session.spawn', {
      cwd: ctx.daemon.directory,
      cols: 80,
      rows: 24,
      resume: true,
    }),
  ).rejects.toMatchObject({ code: 'unauthorized' });
});

test('it lets a session with atc access spawn a session that resumes an agent session in its reach', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: holder,
    data: 'start conversation-own\r',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.get', { session: holder });

    expect(read).toMatchObject({ session: { agentSessionID: 'conversation-own' } });
  });

  const client = createDaemonClient(ctx.buildBridgeSocket(holder));

  registerTestCleanup(() => {
    client.stop();
  });

  await client.sendHello(ctx.daemon.build, {});

  const resumed = await client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'conversation-own',
  });

  expect(getRecord(resumed, 'session')['agentSessionID']).toBe('conversation-own');
});

test('it refuses a spawn from a session with atc access that grants a scope the session lacks', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);

  const widened = await mcp.sendToolCall('atc_session_spawn', {
    cwd: ctx.daemon.directory,
    atcAccess: ['read', 'message'],
  });

  expect(widened.text).toStartWith('unauthorized');
  expect(widened.text).toInclude('cannot grant message');
});

test('it lets a session with atc access grant a sub-session the scopes it holds', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['read', 'spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);

  const narrowed = await mcp.sendToolCall('atc_session_spawn', {
    cwd: ctx.daemon.directory,
    atcAccess: ['read'],
  });

  expect(narrowed.isError).toBeUndefined();
});

test('it refuses a spawn from a session with atc access on another target than its own', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);

  const local = await mcp.sendToolCall('atc_session_spawn', {
    cwd: ctx.daemon.directory,
    target: 'local',
  });

  expect(local.text).toStartWith('target_forbidden');
});

test('it refuses a spawn from a session with atc access that names a workspace source', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);

  const sourced = await mcp.sendToolCall('atc_session_spawn', {
    cwd: '/work/checkout',
    workspace: { kind: 'git', url: 'https://git.example/team/repo.git', ref: 'main' },
  });

  expect(sourced.text).toStartWith('unauthorized');
});

test('it refuses a spawn from a session with atc access that names a skill folder, whether or not the folder exists', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);
  const client = createDaemonClient(ctx.buildBridgeSocket(holder));

  registerTestCleanup(() => {
    client.stop();
  });

  await client.sendHello(ctx.daemon.build, {});

  const folder = join(ctx.daemon.directory, 'runbook');

  mkdirSync(folder);
  writeFileSync(join(folder, 'SKILL.md'), '# Runbook');

  const outcomes = await Promise.allSettled(
    [folder, join(ctx.daemon.directory, 'absent')].map((skill) =>
      client.sendRequest('session.spawn', { cwd: ctx.daemon.directory, skills: [skill] }),
    ),
  );

  expect(outcomes).toMatchObject([
    { status: 'rejected', reason: { code: 'unauthorized' } },
    { status: 'rejected', reason: { code: 'unauthorized' } },
  ]);
});

test('it refuses a message from a session that a TCP principal spawned to a session that the principal claimed but cannot reach', async () => {
  const ctx = await setupTest();

  const owned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    target: 'local',
  });

  const ownedID = String(getRecord(owned, 'session')['id']);

  const remote = await ctx.daemon.openTCPClient();

  await remote.sendHello('atc/test-gateway', { token: 'a'.repeat(32), session: ownedID });

  const spawned = await remote.sendRequest(
    'session.spawn',
    { cwd: ctx.daemon.directory, target: 'box', atcAccess: ['message'] },
    'gw',
  );

  const mcp = await ctx.openSessionMCP(String(getRecord(spawned, 'session')['id']));
  const sent = await mcp.sendToolCall('atc_message_send', { session: ownedID, text: 'hello' });

  expect(sent.text).toStartWith('no_such_session');
});

test('it looks up no pull request on the daemon machine for a session with atc access', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
    atcAccess: ['spawn', 'widen'],
  });

  const holder = String(getRecord(spawned, 'session')['id']);

  const mcp = await ctx.openSessionMCP(holder);
  const worker = await mcp.spawnSession({ cwd: ctx.daemon.directory, name: 'worker' });

  const scope = { pullRequests: [{ repo: 'acme/site', number: 12 }] };

  const scoped = await mcp.sendToolCall('atc_session_spawn', { cwd: ctx.daemon.directory, scope });
  const added = await mcp.sendToolCall('atc_session_scope_add', { session: worker, scope });

  expect({
    codes: [scoped, added].map((result) => result.text.split(':')[0]),
    ghCalls: ctx.readGHCalls(),
  }).toStrictEqual({ codes: ['unauthorized', 'unauthorized'], ghCalls: '' });
});

test('it refuses atc access on a target that runs the agent on the daemon machine', async () => {
  const ctx = await setupTest();

  await expect(
    ctx.daemon.client.sendRequest('session.spawn', {
      cwd: ctx.daemon.directory,
      cols: 80,
      rows: 24,
      target: 'local',
      atcAccess: ['read'],
    }),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it refuses atc access to a sub-session that shares a host whose session lacks the scope', async () => {
  const ctx = await setupTest();

  const parentSpawn = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = String(getRecord(parentSpawn, 'session')['id']);

  await expect(
    ctx.daemon.client.sendRequest('session.spawn', {
      cwd: ctx.daemon.directory,
      cols: 80,
      rows: 24,
      parent,
      atcAccess: ['read'],
    }),
  ).rejects.toMatchObject({ code: 'unauthorized' });
});

test('it keeps the agent session id of a remote session that reports one a session on another host holds', async () => {
  const ctx = await setupTest();

  const first = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const second = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const owner = String(getRecord(first, 'session')['id']);
  const claimer = String(getRecord(second, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: owner,
    data: 'start conversation-kept\r',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.get', { session: owner });

    expect(read).toMatchObject({ session: { agentSessionID: 'conversation-kept' } });
  });

  await ctx.daemon.client.sendRequest('session.input', {
    session: claimer,
    data: 'start conversation-kept\r',
  });

  await waitFor(() => {
    expect(ctx.daemon.logs).toContainEqual(
      expect.stringContaining(`session ${claimer} reported agent session conversation-kept`),
    );
  });

  const read = await ctx.daemon.client.sendRequest('session.get', { session: claimer });

  expect(getRecord(read, 'session')['agentSessionID']).toBeUndefined();
});

test('it keeps the agent session id of a remote session that reports one a stored session on another host holds', async () => {
  const ctx = await setupTest();

  const first = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const stored = String(getRecord(first, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: stored,
    data: 'start conversation-stored\r',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.get', { session: stored });

    expect(read).toMatchObject({ session: { agentSessionID: 'conversation-stored' } });
  });

  await ctx.daemon.restart();

  const second = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const claimer = String(getRecord(second, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: claimer,
    data: 'start conversation-stored\r',
  });

  await waitFor(() => {
    expect(ctx.daemon.logs).toContainEqual(
      expect.stringContaining(`session ${claimer} reported agent session conversation-stored`),
    );
  });

  const read = await ctx.daemon.client.sendRequest('session.get', { session: claimer });

  expect(getRecord(read, 'session')['agentSessionID']).toBeUndefined();
});

test('it answers the adapter command for a session on the daemon machine', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-resume-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planResumeCommand: (cwd) => `cd '${cwd}' && claude --resume`,
      }),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const answer = await daemon.client.sendRequest('session.resumeCommand', {
    session: getRecord(spawned, 'session')['id'],
  });

  expect(answer).toStrictEqual({ command: `cd '${daemon.directory}' && claude --resume` });
});

test('it refuses the command for a session on another machine as unsupported', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-resume-',
    options: (paths) => {
      const provider = {
        ...createStubExecutionProvider({ kind: 'imp-like', remote: true }),
        readGuest: () =>
          Promise.resolve({ directory: join(paths.directory, 'guest'), atc: null, signIn: null }),
      };

      return {
        adapter: buildMockAgentAdapter({
          planResumeCommand: (cwd) => `cd '${cwd}' && claude --resume`,
        }),
        targets: [{ id: 'box', kind: provider.kind, options: {}, identity: 'test:box', provider }],
        defaultTarget: 'box',
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await expect(
    daemon.client.sendRequest('session.resumeCommand', { session: id }),
  ).rejects.toMatchObject({
    code: 'unsupported',
    message: `session '${id}' runs on target 'box', so it cannot resume outside atc on this machine`,
  });
});

test('it refuses the command for an agent that builds none as unsupported', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-resume-',
    options: () => ({
      adapter: buildMockAgentAdapter({ planResumeCommand: () => null }),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await expect(
    daemon.client.sendRequest('session.resumeCommand', { session: id }),
  ).rejects.toMatchObject({
    code: 'unsupported',
    message: `agent 'claude' of session '${id}' cannot resume outside atc`,
  });
});

test('it answers a session id the daemon does not hold as no such session', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-resume-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planResumeCommand: (cwd) => `cd '${cwd}' && claude --resume`,
      }),
    }),
  });

  await expect(
    daemon.client.sendRequest('session.resumeCommand', { session: 'nonexistent' }),
  ).rejects.toMatchObject({ code: 'no_such_session', message: "no session 'nonexistent'" });
});

test('it refuses a remote Claude spawn when the host has no atc and the daemon has none to copy', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await expect(spawned).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { provider: 'imp', agent: 'claude', problem: 'no_guest_atc' },
  });

  expect(ctx.port.collectImpNames()).toBeEmpty();
});

test.each(['codex', 'grok'])(
  'it starts a %s session on an imp that has no atc and gets none, since its launch runs no atc',
  async (agent) => {
    const temporaryDirectory = createTempDir('atc-imp-guest-');
    const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
    const port = createStubImpPort();
    const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

    const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
      agents: { [agent]: { bin: clis.claude } },
    });

    port.setHomeDir(createTempDir('atc-imp-guest-home-').path);

    const daemon = await startTestDaemon({
      prefix: 'atc-imp-guest-daemon-',
      options: () => ({
        adapters: buildAgentAdapters(config, buildMockHostServices()),
        targets: [
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              ctx.port,
              { guestDir: ctx.guestDir },
              {
                reconnectDelaysMs: [0, 0, 0],
                atcBinary: null,
                version: createHostServices().version,
              },
            ),
          },
        ],
        defaultTarget: 'box',
      }),
    });

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      agent,
      cols: 80,
      rows: 24,
    });

    expect(spawned['session']).toMatchObject({
      agent,
      locator: { targetID: 'box' },
      lifecycle: { harness: 'running' },
    });
  },
);

test('it gives a remote Claude session settings, a statusline, and a mod that report through the atc in its host', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir, guestATC: ctx.clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const directory = join(ctx.guestDir, 'sessions', String(getRecord(spawned, 'session')['id']));
  const settings: unknown = JSON.parse(readFileSync(join(directory, 'settings.json'), 'utf8'));
  const guestATC = join(ctx.guestDir, 'bin', 'atc');

  expect(settings).toMatchObject({
    hooks: {
      SessionStart: [
        { hooks: [{ command: `"${guestATC}" hook-report --agent='claude'` }] },
        { hooks: [{ command: expect.stringContaining('CLAUDE_ENV_FILE') }] },
      ],
    },
    statusLine: { command: `"${guestATC}" statusline --agent='claude'` },
  });

  expect(readFileSync(join(directory, 'atc-bridge', 'hooks', 'atc-cli.ts'), 'utf8')).toInclude(
    JSON.stringify([guestATC]),
  );

  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([
    expect.objectContaining({
      argv: [
        'sh',
        '-c',
        expect.any(String),
        'sh',
        join(directory, 'scratch'),
        expect.any(String),
        '--session-id',
        expect.any(String),
        '--add-dir',
        join(directory, 'scratch'),
        '--settings',
        join(directory, 'settings.json'),
        '--plugin-dir',
        join(directory, 'atc-bridge'),
      ],
    }),
  ]);
});

test("it gives a remote Claude session the target's sessionEnv value for a key the agent's env also sets", async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude, env: { NOTES_VAULT: 'desk/notes-key' } } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            {
              guestDir: ctx.guestDir,
              guestATC: ctx.clis.atc,
              sessionEnv: { NOTES_VAULT: 'box/notes-key' },
            },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const directory = buildGuestSessionDirectory(
    ctx.guestDir,
    String(getRecord(spawned, 'session')['id']),
  );

  const settings = await readJSONRecord(Bun.file(buildGuestSettingsPath(directory)));

  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'expected the harness start request');

  expect(getRecord(settings, 'env')['NOTES_VAULT']).toBe('box/notes-key');
  expect(request.env['NOTES_VAULT']).toBe('box/notes-key');
});

test('it starts a remote Claude session only once its mod is in the host, so a slow write still gives the session its note tool', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir, guestATC: ctx.clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const write = ctx.port.startCommandHold('tar -x -z');

  const spawning = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await write.entered;

  // a harness start that skips the wait takes a few milliseconds, so it lands well inside a write held for 500 ms
  await expect(
    waitFor(
      () => {
        expect(ctx.port.sessionRequests).not.toBeEmpty();
      },
      { timeoutMs: 500 },
    ),
  ).rejects.toThrow();

  write.stop();

  const spawned = await spawning;

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.input', { session: id, data: 'note mod in place\r' });

  await waitFor(
    async () => {
      const read = await daemon.client.sendRequest('events.read', { session: id });

      expect(read['events']).toPartiallyContain({
        kind: 'note',
        label: 'progress',
        detail: 'mod in place',
      });
    },
    { timeoutMs: 2000 },
  );
});

test("it takes a remote session's hook reports from a socket that serves that session alone", async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir, guestATC: ctx.clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const first = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const second = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const firstID = String(getRecord(first, 'session')['id']);
  const secondID = String(getRecord(second, 'session')['id']);

  await daemon.client.sendRequest('session.input', {
    session: secondID,
    data: `forge ${firstID}\r`,
  });

  await daemon.client.sendRequest('session.input', { session: secondID, data: 'notify own\r' });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({
      sessions: [
        { id: firstID, state: 'working' },
        { id: secondID, state: 'blocked', lastMsg: 'own' },
      ],
    });
  });
});

test('it keeps a nested harness inside a remote session from rebinding that session', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir, guestATC: ctx.clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.input', {
    session: id,
    data: 'start agent-remote-1\r',
  });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({ sessions: [{ id, agentSessionID: 'agent-remote-1' }] });
  });

  await daemon.client.sendRequest('session.input', {
    session: id,
    data: 'nested nested-codex-1\r',
  });

  await daemon.client.sendRequest('session.input', { session: id, data: 'notify own\r' });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({
      sessions: [{ id, state: 'blocked', lastMsg: 'own', agentSessionID: 'agent-remote-1' }],
    });
  });
});

test('it copies its own atc binary into an imp that has none', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: ctx.clis.atc,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 80, rows: 24 });

  const installed = join(ctx.guestDir, 'bin', 'atc');

  expect(readFileSync(installed, 'utf8')).toBe(readFileSync(ctx.clis.atc, 'utf8'));
  expect(statSync(installed).mode & 0o111).toBe(0o111);
});

test('it refuses a remote spawn whose agent is not signed in on the host, before any harness starts', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({ bin: ctx.clis.claude, args: [] }),
        planAuthCheck: () => ['false'],
      }),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await expect(spawned).rejects.toMatchObject({
    code: 'auth_not_configured',
    data: { agent: 'claude', target: 'box' },
  });

  expect(ctx.port.sessionRequests).toBeEmpty();
});

test('it destroys the host of its own that a remote spawn readied when its agent is not signed in there', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({ bin: ctx.clis.claude, args: [] }),
        planAuthCheck: () => ['false'],
      }),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await Promise.allSettled([spawned]);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawned).rejects.toMatchObject({ code: 'auth_not_configured' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toStartWith('imps.create '),
  ]);

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it answers outcome_unknown for a spawn whose agent is not signed in on a host it cannot destroy', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({ bin: ctx.clis.claude, args: [] }),
        planAuthCheck: () => ['false'],
      }),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  await expect(
    daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      cols: 80,
      rows: 24,
      idempotencyKey: 'k-1',
    }),
  ).rejects.toMatchObject({ code: 'outcome_unknown' });
});

test('it keeps the key of a spawn whose agent is not signed in on a host it cannot destroy as outcome_unknown, so a retry creates no imp', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({ bin: ctx.clis.claude, args: [] }),
        planAuthCheck: () => ['false'],
      }),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const params = { cwd: daemon.directory, cols: 80, rows: 24, idempotencyKey: 'k-1' };

  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  await Promise.allSettled([daemon.client.sendRequest('session.spawn', params)]);

  const retried = daemon.client.sendRequest('session.spawn', params);

  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toStartWith('imps.create '),
  ]);

  expect(ctx.port.collectImpNames()).toStrictEqual([expect.toStartWith('atc-')]);
});

test('it revives a slept remote session whose transcript only its imp holds', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir, guestATC: ctx.clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.input', {
    session: id,
    data: 'start agent-remote-1\r',
  });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({ sessions: [{ id, agentSessionID: 'agent-remote-1' }] });
  });

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({ sessions: [{ id, state: 'working', lastMsg: 'revived' }] });
});

test('it refuses a remote Claude spawn when the atc the target names is missing from the host', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: ctx.clis.claude } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir, guestATC: ctx.clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  rmSync(ctx.clis.atc);

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await expect(spawned).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { provider: 'imp', problem: 'no_guest_atc' },
  });

  expect(ctx.port.sessionRequests).toBeEmpty();
});

test('it refuses a remote spawn of an agent that never runs remotely, without blaming a missing atc', async () => {
  const temporaryDirectory = createTempDir('atc-imp-guest-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const ctx = { port, guestDir: join(temporaryDirectory.path, 'g'), clis };

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-guest-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        id: 'zai',
        planSpawn: () => ({ bin: ctx.clis.claude, args: [] }),
        planGuestSpawn: () => null,
      }),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            ctx.port,
            { guestDir: ctx.guestDir, guestATC: ctx.clis.atc },
            {
              reconnectDelaysMs: [0, 0, 0],
              atcBinary: null,
              version: createHostServices().version,
            },
          ),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  await expect(
    daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      cols: 80,
      rows: 24,
      agent: 'zai',
    }),
  ).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { provider: 'imp', agent: 'zai', problem: 'remote_unsupported' },
  });
});
