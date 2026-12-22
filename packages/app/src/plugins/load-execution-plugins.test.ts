import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCAL_TARGET, parseConfig } from '@atc/config';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildStubBrokeredAgentAdapter } from '@atc/daemon/test-utils/build-stub-brokered-agent-adapter';
import { createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { getOnlyImpName } from '@atc/execution-imp/test-utils/get-only-imp-name';
import { createLocalPTYProvider } from '@atc/execution-local';
import { createClaudeAdapter } from '@atc/harness-claude';
import { createStubEchoClaude } from '@atc/harness-claude/test-utils/create-stub-echo-claude';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { openBridgeSocket, sendBridgeRequest } from '@atc/protocol/session';
import { buildTargetIdentity } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { z } from 'zod';
import { createHostServices } from '../daemon/create-host-services';
import { createStubGuestCLIs } from '../test-utils/create-stub-guest-clis';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { loadExecutionPlugins } from './load-execution-plugins';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-imp-bridge-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const guestDir = join(temporaryDirectory.path, 'g');
  const port = createStubImpPort();
  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { bin: clis.claude } } });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-bridge-daemon-',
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
            port,
            { guestDir, guestATC: clis.atc },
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

  return { daemon, port, directory: temporaryDirectory.path, guestDir };
}

test('it loads only the plugins the targets name, each once', async () => {
  const plugins = await loadExecutionPlugins([
    { id: 'local', provider: 'local-pty', options: {} },
    { id: 'spare', provider: 'local-pty', options: {} },
  ]);

  expect(plugins.map((plugin) => plugin.id)).toStrictEqual(['local-pty']);
});

test('it loads the modules of no provider but the one the targets name', async () => {
  const loader = join(import.meta.dir, 'load-execution-plugins.ts');
  const script = `const { loadExecutionPlugins } = await import(${JSON.stringify(loader)}); await loadExecutionPlugins([{ id: 'local', provider: 'local-pty', options: {} }]); console.log(JSON.stringify(Object.keys(require.cache)));`;
  const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe' });

  const output = await new Response(child.stdout).text();

  const loaded = z.array(z.string()).parse(JSON.parse(output));
  const providerModules = loaded.filter((path) => path.includes('/packages/execution/'));

  expect(providerModules).toContainEqual(
    expect.stringContaining('/packages/execution/local/src/index.ts'),
  );

  // the config reader loads each plugin's legacy placeholders from a light module of its package
  expect(providerModules).toSatisfyAll(
    (path: string) =>
      path.includes('/packages/execution/local/') ||
      path.endsWith('/packages/execution/imp/src/imp-legacy-broker-placeholders.ts'),
  );
});

test('it loads no plugin for a provider this build does not ship', async () => {
  const plugins = await loadExecutionPlugins([{ id: 'far', provider: 'teleport', options: {} }]);

  expect(plugins).toStrictEqual([]);
});

test("it delivers a message to a remote session's tap", async () => {
  const ctx = await setupTest();

  const tapLog = join(ctx.directory, 'tap.log');

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', { session: id, data: `tap ${tapLog}\r` });

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'hello',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(readFileSync(tapLog, 'utf8')).toInclude(`"id":"${String(sent['message'])}"`);
    expect(read).toMatchObject({ status: 'delivered' });
  });
});

test('it records the answer a remote session reports to a message its tap took', async () => {
  const ctx = await setupTest();

  const tapLog = join(ctx.directory, 'tap.log');

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', { session: id, data: `tap ${tapLog}\r` });

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'hello',
  });

  const messageID = String(sent['message']);

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: messageID });

    expect(read).toMatchObject({ status: 'delivered' });
  });

  await ctx.daemon.client.sendRequest('session.input', {
    session: id,
    data: `answer ${messageID} the answer\r`,
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: messageID });

    expect(read).toMatchObject({ status: 'answered', answer: 'the answer' });
  });
});

test("it answers a status read on a remote session's bridge with that session's own state", async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const socketName = id
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, '')
    .slice(0, 16);

  const status = await sendBridgeRequest(
    join(ctx.guestDir, 'run', `${socketName}.sock`),
    'status.read',
    {},
    2000,
  );

  expect(status).toStrictEqual({
    id: expect.toBeString(),
    ok: true,
    state: 'working',
    lastMsg: 'started',
  });
});

test('it answers an op the bridge does not offer with forbidden and closes the connection', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const socketName = id
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, '')
    .slice(0, 16);

  const answers: Readonly<Record<string, unknown>>[] = [];

  const socket = await openBridgeSocket(join(ctx.guestDir, 'run', `${socketName}.sock`), (line) => {
    answers.push(line);
  });

  registerTestCleanup(() => {
    socket.end();
  });

  socket.writeLine({ version: 1, id: 'list', op: 'session.list' });

  await socket.closed;

  expect(answers).toStrictEqual([{ id: 'list', ok: false, code: 'forbidden' }]);
});

test('it delivers a message sent after a sleep and a wake to the tap that ran before, and each message once', async () => {
  const ctx = await setupTest();

  const tapLog = join(ctx.directory, 'tap.log');

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', {
    session: id,
    data: 'start agent-remote-1\r',
  });

  await ctx.daemon.client.sendRequest('session.input', { session: id, data: `tap ${tapLog}\r` });

  const before = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'before',
  });

  await waitFor(() => {
    expect(readFileSync(tapLog, 'utf8')).toInclude(`"id":"${String(before['message'])}"`);
  });

  await ctx.daemon.client.sendRequest('session.kill', { session: id });
  await ctx.daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  const after = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'after',
  });

  await waitFor(() => {
    const printed = readFileSync(tapLog, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line): unknown => JSON.parse(line));

    expect(printed).toStrictEqual([
      {
        id: before['message'],
        from: 'owner',
        sender: { kind: 'owner', name: 'owner' },
        text: 'before',
        sentAt: expect.toBeNumber(),
      },
      {
        id: after['message'],
        from: 'owner',
        sender: { kind: 'owner', name: 'owner' },
        text: 'after',
        sentAt: expect.toBeNumber(),
      },
    ]);
  });
});

test('it delivers a message and a note held back while the bridge was unreachable once each after it reconnects', async () => {
  const ctx = await setupTest();

  const tapLog = join(ctx.directory, 'tap.log');

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });
  await ctx.daemon.client.sendRequest('session.input', { session: id, data: `tap ${tapLog}\r` });

  const first = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'first',
  });

  await waitFor(() => {
    expect(readFileSync(tapLog, 'utf8')).toInclude(`"id":"${String(first['message'])}"`);
  });

  ctx.port.startRelayRefusal();
  ctx.port.stopRelays();

  const held = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'held',
  });

  await ctx.daemon.client.sendRequest('session.input', { session: id, data: 'note while away\r' });

  await waitFor(() => {
    expect(
      ctx.daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    ).toInclude('GOT:note while away');
  });

  const heldBefore = await ctx.daemon.client.sendRequest('message.get', {
    message: held['message'],
  });

  ctx.port.stopRelayRefusal();

  await waitFor(() => {
    const printed = readFileSync(tapLog, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line): unknown => JSON.parse(line));

    expect(printed).toMatchObject([{ id: first['message'] }, { id: held['message'] }]);

    expect(ctx.daemon.events.filter((event) => event.ev === 'SessionNote')).toMatchObject([
      { text: 'while away' },
    ]);
  });

  expect(heldBefore['status']).toBe('queued');
});

test('it prints a message whose ack was lost once, and acks it again when the tap reconnects', async () => {
  const ctx = await setupTest();

  const tapLog = join(ctx.directory, 'tap.log');

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.daemon.client.sendRequest('session.input', { session: id, data: `tap ${tapLog}\r` });

  const ready = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'ready',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: ready['message'] });

    expect(read).toMatchObject({ status: 'delivered' });
  });

  ctx.port.startGuestByteDrop();

  const lost = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'lost ack',
  });

  await waitFor(() => {
    expect(readFileSync(tapLog, 'utf8')).toInclude(`"id":"${String(lost['message'])}"`);
  });

  const unacked = await ctx.daemon.client.sendRequest('message.get', { message: lost['message'] });

  ctx.port.stopGuestByteDrop();
  ctx.port.stopRelays();

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: lost['message'] });

    const printed = readFileSync(tapLog, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line): unknown => JSON.parse(line));

    expect(read['status']).toBe('delivered');
    expect(printed).toMatchObject([{ id: ready['message'] }, { id: lost['message'] }]);
  });

  expect(unacked['status']).toBe('queued');
});

test("it records a remote session's note, needs-input and turn-done after impd closes its hook forward", async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const socketName = id
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, '')
    .slice(0, 16);

  const socketPath = join(ctx.guestDir, 'run', `${socketName}.sock`);

  await waitFor(() => {
    expect(existsSync(socketPath)).toBeTrue();
  });

  ctx.port.stopForwards({ kind: 'closed', code: 1006, reason: '' });

  const closedSocket = existsSync(socketPath);

  await waitFor(() => {
    expect(existsSync(socketPath)).toBeTrue();
  });

  await ctx.daemon.client.sendRequest('session.input', {
    session: id,
    data: 'note after the forward closed\r',
  });

  await ctx.daemon.client.sendRequest('session.input', {
    session: id,
    data: 'notify Claude needs your permission to use Bash\r',
  });

  await ctx.daemon.client.sendRequest('session.input', { session: id, data: 'stop\r' });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('events.read', { session: id });

    expect(read['events']).toMatchObject([
      { kind: 'note', label: 'progress', detail: 'after the forward closed' },
      { kind: 'blocked', detail: 'Claude needs your permission to use Bash' },
      { kind: 'done', detail: null },
    ]);
  });

  expect(closedSocket).toBeFalse();
});

test('it lists an agent whose binary is missing here as spawnable only on the imp target', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-imp-missing-',
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({
          profile: {
            label: 'Claude',
            kind: 'claude',
            bin: join(paths.directory, 'missing', 'claude'),
            models: null,
            spawnOptions: {
              model: {
                supported: false,
                values: null,
                examples: [],
                default: null,
                backendEffect: null,
                note: null,
              },
              effort: {
                supported: false,
                values: null,
                examples: [],
                default: null,
                backendEffect: null,
                note: null,
              },
            },
          },
          planSpawn: () => ({ bin: fakeClaude, args: [] }),
        }),
        targets: [
          {
            id: LOCAL_TARGET.id,
            kind: LOCAL_TARGET.provider,
            options: LOCAL_TARGET.options,
            identity: buildTargetIdentity(LOCAL_TARGET.provider, LOCAL_TARGET.options),
            provider: createLocalPTYProvider(),
          },
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              createStubImpPort(),
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: LOCAL_TARGET.id,
      };
    },
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['agents']).toStrictEqual([
    {
      id: 'claude',
      label: 'Claude',
      kind: 'claude',
      installed: false,
      brokerAuth: false,
      brokerRequired: false,
      spawnTargets: ['box'],
      capabilities: {
        spawn: true,
        headless: false,
        readTranscript: false,
        message: false,
        attach: true,
        screen: true,
        input: true,
      },
      models: null,
      spawnOptions: {
        model: {
          supported: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
          available: false,
        },
        effort: {
          supported: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
          available: false,
        },
        pluginDirs: {
          supported: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
          available: false,
        },
        tools: {
          supported: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
          available: false,
        },
        skills: {
          supported: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
          available: false,
        },
        permissionMode: {
          supported: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
          available: false,
        },
        outputSchema: {
          supported: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
          available: false,
        },
      },
    },
  ]);
});

test('it lists the imp target as remote and the local target as not', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-imp-missing-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        {
          id: LOCAL_TARGET.id,
          kind: LOCAL_TARGET.provider,
          options: LOCAL_TARGET.options,
          identity: buildTargetIdentity(LOCAL_TARGET.provider, LOCAL_TARGET.options),
          provider: createLocalPTYProvider(),
        },
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            createStubImpPort(),
            { guestDir: join(paths.directory, 'g') },
            { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
          ),
        },
      ],
      defaultTarget: LOCAL_TARGET.id,
    }),
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['targets']).toMatchObject([
    { id: 'local', remote: false },
    { id: 'box', remote: true },
  ]);
});

test('it spawns an agent whose binary is missing here on the imp target', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-imp-missing-',
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({
          profile: {
            label: 'Claude',
            kind: 'claude',
            bin: join(paths.directory, 'missing', 'claude'),
            models: null,
            spawnOptions: {
              model: {
                supported: false,
                values: null,
                examples: [],
                default: null,
                backendEffect: null,
                note: null,
              },
              effort: {
                supported: false,
                values: null,
                examples: [],
                default: null,
                backendEffect: null,
                note: null,
              },
            },
          },
          planSpawn: () => ({ bin: fakeClaude, args: [] }),
        }),
        targets: [
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              createStubImpPort(),
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: 'box',
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    target: 'box',
  });

  expect(getRecord(spawned, 'session')).toMatchObject({
    agent: 'claude',
    locator: { targetID: 'box' },
    state: 'working',
  });
});

test('it refuses an agent whose binary is missing here on the local target', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-imp-missing-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter({
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: join(paths.directory, 'missing', 'claude'),
          models: null,
          spawnOptions: {
            model: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
            effort: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
          },
        },
      }),
      targets: [
        {
          id: LOCAL_TARGET.id,
          kind: LOCAL_TARGET.provider,
          options: LOCAL_TARGET.options,
          identity: buildTargetIdentity(LOCAL_TARGET.provider, LOCAL_TARGET.options),
          provider: createLocalPTYProvider(),
        },
      ],
      defaultTarget: LOCAL_TARGET.id,
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    target: 'local',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawn).rejects.toMatchObject({
    code: 'unsupported',
    message: "agent 'claude' is registered but not installed on this host",
  });

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it provisions the host of a spawn whose custom secret impd lists as static', async () => {
  const temporaryDirectory = createTempDir('atc-static-secret-');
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

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-static-secret-daemon-',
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
    grantable: ['glm'],
  });

  ctx.port.createSecret('glm', 'static', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const binding = await store.readAuthBinding(toSessionID(id));
  const grants = await ctx.port.readGrants(imp);

  expect(
    ctx.port.sessionRequests.map((request) => [
      request.kind,
      request.kind === 'start' ? request.require : undefined,
    ]),
  ).toStrictEqual([['start', ['broker']]]);

  expect(grants).toStrictEqual(['glm']);
  expect(binding).toMatchObject({ state: 'ready', revision: 1, hostName: imp });
});

test('it revives a session bound to a custom secret after impd lists that secret as static', async () => {
  const temporaryDirectory = createTempDir('atc-static-secret-');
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

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-static-secret-daemon-',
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
    grantable: ['glm'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  await daemon.client.sendRequest('session.kill', { session: id });

  ctx.port.createSecret('glm', 'static', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  const grants = await ctx.port.readGrants(imp);

  expect(
    ctx.port.sessionRequests.map((request) => [
      request.kind,
      request.kind === 'start' ? request.require : undefined,
    ]),
  ).toStrictEqual([
    ['start', ['broker']],
    ['start', ['broker']],
  ]);

  expect(grants).toStrictEqual(['glm']);
});
