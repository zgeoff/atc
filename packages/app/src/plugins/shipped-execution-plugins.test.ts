import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { parseConfig } from '@atc/config';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { createRuntimeAuthBinder } from '@atc/daemon';
import { buildMockAuthBinding } from '@atc/daemon/test-utils/build-mock-auth-binding';
import { buildStubBrokeredAgentAdapter } from '@atc/daemon/test-utils/build-stub-brokered-agent-adapter';
import { buildStubBrokeredGatewayAdapter } from '@atc/daemon/test-utils/build-stub-brokered-gateway-adapter';
import { buildStubProxiedAgentAdapter } from '@atc/daemon/test-utils/build-stub-proxied-agent-adapter';
import { startGitHTTPServer } from '@atc/daemon/test-utils/start-git-http-server';
import { IMP_PLUGIN, createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { getOnlyImpName } from '@atc/execution-imp/test-utils/get-only-imp-name';
import { startStubCloneMirror } from '@atc/execution-imp/test-utils/start-stub-clone-mirror';
import { startStubGitHub } from '@atc/execution-imp/test-utils/start-stub-github';
import { createLocalPTYProvider } from '@atc/execution-local';
import { buildRecordedClaudeStream } from '@atc/harness-claude/test-utils/build-recorded-claude-stream';
import { createStubEchoClaude } from '@atc/harness-claude/test-utils/create-stub-echo-claude';
import { createStubRecordingClaude } from '@atc/harness-claude/test-utils/create-stub-recording-claude';
import { verifyRestoredFleet } from '@atc/lifecycle';
import { getHostCredentials } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { buildTargetIdentity } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import { startTestImpd } from '@impz/testing';
import { isRecord, systemClock } from '@zgeoff/std';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import invariant from 'tiny-invariant';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { createHostServices } from '../daemon/create-host-services';
import { createStubGuestCLIs } from '../test-utils/create-stub-guest-clis';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createShippedExecutionProvider } from './create-shipped-execution-provider';
import { SHIPPED_EXECUTION_PLUGINS } from './shipped-execution-plugins';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';

async function setupTest() {
  const git = await createGitFixture({ prefix: 'atc-imp-workspace-git-' });

  const temporaryDirectory = createTempDir('atc-imp-workspace-');
  const port = createStubImpPort();

  const provider = createImpProvider(
    port,
    { guestDir: join(temporaryDirectory.path, 'g') },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    provider.dispose();
  });

  return {
    port,
    provider,
    createRebindingProvider: () => {
      const rebinding = createImpProvider(
        port,
        { guestDir: join(temporaryDirectory.path, 'g'), rebindChangedAuth: true },
        { atcBinary: null, version: '1.0.0' },
      );

      registerTestCleanup(() => {
        rebinding.dispose();
      });

      return rebinding;
    },
    marker: join(temporaryDirectory.path, 'claude-starts.log'),
    buildGatewayOptions: () => {
      const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

      return {
        adapters: buildAgentAdapters(
          parseConfig(SHIPPED_HARNESS_PLUGINS, {
            authProfiles: {
              glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
            },
            agents: {
              claude: { bin: fakeClaude },
              glm: {
                kind: 'claude',
                bin: fakeClaude,
                baseURL: 'https://api.z.ai/api/anthropic',
                auth: {
                  profiles: ['glm'],
                  placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
                },
              },
              zai: { kind: 'claude', bin: fakeClaude, baseURL: 'https://api.z.ai/api/anthropic' },
            },
          }),
          buildMockHostServices(),
        ),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local-pty:test',
            provider: createLocalPTYProvider(),
          },
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider },
        ],
        defaultTarget: 'local',
      };
    },
    createImpdBroker: (url: string, token: string) => {
      const built = createShippedExecutionProvider({
        plugins: [IMP_PLUGIN],
        config: {
          id: 'box',
          provider: 'imp',
          options: { url, tokenEnv: 'ATC_TEST_IMP_TOKEN', image: 'ubuntu' },
        },
        host: buildMockHostServices({ version: '1.0.0' }),
        stateDir: temporaryDirectory.path,
        env: { ATC_TEST_IMP_TOKEN: token },
        authProfiles: new Map(),
      });

      invariant(built.provider);

      const credentials = getHostCredentials(built.provider);

      invariant(credentials.kind === 'broker');

      return credentials.broker;
    },
    directory: temporaryDirectory.path,
    upstream: git.upstream,
    work: git.work,
    sha: git.sha,
    env: git.env,
  };
}

test('it ships the local PTY, docker, sprites and imp execution plugins, each under its own id', async () => {
  const loaded = await Promise.all(
    [...SHIPPED_EXECUTION_PLUGINS].map(async ([id, loadPlugin]) => {
      const plugin = await loadPlugin();

      return [id, plugin.id];
    }),
  );

  expect(loaded).toStrictEqual([
    ['local-pty', 'local-pty'],
    ['docker', 'docker'],
    ['sprites', 'sprites'],
    ['imp', 'imp'],
  ]);
});

// stored sessions hold this exact string for the config, so a change to it
// would refuse every one of them as bound to a changed target
test('it builds the imp identity a stored session holds for a fixed config', () => {
  expect(
    buildTargetIdentity(
      'imp',
      {
        url: 'http://impd.example:7070',
        tokenEnv: 'EXAMPLE_TOKEN',
        image: 'dev',
        memoryMib: 4096,
        guestATC: 'bundled',
        rebindChangedAuth: true,
        dropSysAdmin: true,
        trustClonedWorkspace: true,
      },
      IMP_PLUGIN.identity,
    ),
  ).toBe('imp:reach-v1:6b55bacee6685673');
});

test.each([
  ['image', 'dev', 'ci'],
  ['guestATC', '/usr/bin/atc', '/opt/atc'],
  ['memoryMib', 2048, 4096],
  ['maxMemoryMib', 2048, 4096],
  ['rebindChangedAuth', false, true],
])('it preserves the imp identity when %s changes', (key, before, after) => {
  expect(buildTargetIdentity('imp', { [key]: before }, IMP_PLUGIN.identity)).toBe(
    buildTargetIdentity('imp', { [key]: after }, IMP_PLUGIN.identity),
  );
});

test.each([
  ['sets', { url: 'http://impd.example:7070' }, { socket: '/run/mirror.sock' }],
  [
    'moves',
    { url: 'http://impd.example:7070', cloneMirror: { socket: '/a.sock' } },
    { socket: '/b.sock' },
  ],
])('it keeps the imp identity of a target whose cloneMirror %s', (_label, before, cloneMirror) => {
  expect(buildTargetIdentity('imp', before, IMP_PLUGIN.identity)).toBe(
    buildTargetIdentity('imp', { ...before, cloneMirror }, IMP_PLUGIN.identity),
  );
});

test.each([
  ['url', 'http://server-a', 'http://server-b'],
  ['tokenEnv', 'TOKEN_A', 'TOKEN_B'],
  ['tokenFile', '/tokens/a', '/tokens/b'],
  ['impPrefix', 'home-', 'work-'],
  ['guestDir', '/tmp/atc', '/opt/atc'],
  ['dropSysAdmin', false, true],
  ['trustClonedWorkspace', false, true],
])('it builds another imp identity when %s changes', (key, before, after) => {
  expect(buildTargetIdentity('imp', { [key]: before }, IMP_PLUGIN.identity)).not.toBe(
    buildTargetIdentity('imp', { [key]: after }, IMP_PLUGIN.identity),
  );
});

test('it reads the name, id and issuer of the imp a session runs on', async () => {
  const port = createStubImpPort();

  const daemon = await startTestDaemon({
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({ planSpawn: () => ({ bin: fakeClaude, args: [] }) }),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local-pty:test',
            provider: createLocalPTYProvider(),
          },
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              port,
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: 'local',
      };
    },
  });

  const readHost = async (session: unknown) => {
    const got = await daemon.client.sendRequest('session.get', { session });

    return getRecord(got, 'session')['host'];
  };

  const readImpID = async (name: string) => {
    const imp = await port.readImp(name);

    invariant(imp !== null, `impd holds no imp ${name}`);

    return imp.id;
  };

  const ctx = { ...daemon, port, readHost, readImpID };

  ctx.port.issuer = 'https://impd.example.test';

  const spawned = await ctx.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  const [name] = ctx.port.collectImpNames();

  invariant(name !== undefined, 'the spawn created no imp');

  const impID = await ctx.readImpID(name);
  const host = await ctx.readHost(getRecord(spawned, 'session')['id']);

  expect(host).toStrictEqual({ name, id: impID, issuer: 'https://impd.example.test' });
});

test('it reads no host key for a local session', async () => {
  const port = createStubImpPort();

  const daemon = await startTestDaemon({
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({ planSpawn: () => ({ bin: fakeClaude, args: [] }) }),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local-pty:test',
            provider: createLocalPTYProvider(),
          },
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              port,
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: 'local',
      };
    },
  });

  const readHost = async (session: unknown) => {
    const got = await daemon.client.sendRequest('session.get', { session });

    return getRecord(got, 'session')['host'];
  };

  const readImpID = async (name: string) => {
    const imp = await port.readImp(name);

    invariant(imp !== null, `impd holds no imp ${name}`);

    return imp.id;
  };

  const ctx = { ...daemon, port, readHost, readImpID };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    target: 'local',
  });

  const host = await ctx.readHost(getRecord(spawned, 'session')['id']);

  expect(getRecord(spawned, 'session')).not.toContainKey('host');
  expect(host).toBeUndefined();
});

test('it reads a host with a name and an id but no issuer while impd has identity off', async () => {
  const port = createStubImpPort();

  const daemon = await startTestDaemon({
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({ planSpawn: () => ({ bin: fakeClaude, args: [] }) }),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local-pty:test',
            provider: createLocalPTYProvider(),
          },
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              port,
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: 'local',
      };
    },
  });

  const readHost = async (session: unknown) => {
    const got = await daemon.client.sendRequest('session.get', { session });

    return getRecord(got, 'session')['host'];
  };

  const readImpID = async (name: string) => {
    const imp = await port.readImp(name);

    invariant(imp !== null, `impd holds no imp ${name}`);

    return imp.id;
  };

  const ctx = { ...daemon, port, readHost, readImpID };

  ctx.port.issuer = null;

  const spawned = await ctx.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  const [name] = ctx.port.collectImpNames();

  invariant(name !== undefined, 'the spawn created no imp');

  const impID = await ctx.readImpID(name);
  const host = await ctx.readHost(getRecord(spawned, 'session')['id']);

  expect(host).toStrictEqual({ name, id: impID });
});

test('it reads the new imp id after the imp is destroyed and made again under the same name', async () => {
  const port = createStubImpPort();

  const daemon = await startTestDaemon({
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({ planSpawn: () => ({ bin: fakeClaude, args: [] }) }),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local-pty:test',
            provider: createLocalPTYProvider(),
          },
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              port,
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: 'local',
      };
    },
  });

  const readHost = async (session: unknown) => {
    const got = await daemon.client.sendRequest('session.get', { session });

    return getRecord(got, 'session')['host'];
  };

  const readImpID = async (name: string) => {
    const imp = await port.readImp(name);

    invariant(imp !== null, `impd holds no imp ${name}`);

    return imp.id;
  };

  const ctx = { ...daemon, port, readHost, readImpID };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    target: 'box',
    resume: 'agent-session-1',
  });

  const id = getRecord(spawned, 'session')['id'];
  const [name] = ctx.port.collectImpNames();

  invariant(name !== undefined, 'the spawn created no imp');

  const oldImpID = await ctx.readImpID(name);

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.port.destroyImp(name);
  await ctx.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  const newImpID = await ctx.readImpID(name);

  expect(newImpID).not.toBe(oldImpID);

  const host = await ctx.readHost(id);

  expect(host).toStrictEqual({ name, id: newImpID, issuer: expect.any(String) });
});

test("it reads a sub-session's host as its parent's host", async () => {
  const port = createStubImpPort();

  const daemon = await startTestDaemon({
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({ planSpawn: () => ({ bin: fakeClaude, args: [] }) }),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local-pty:test',
            provider: createLocalPTYProvider(),
          },
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              port,
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: 'local',
      };
    },
  });

  const readHost = async (session: unknown) => {
    const got = await daemon.client.sendRequest('session.get', { session });

    return getRecord(got, 'session')['host'];
  };

  const readImpID = async (name: string) => {
    const imp = await port.readImp(name);

    invariant(imp !== null, `impd holds no imp ${name}`);

    return imp.id;
  };

  const ctx = { ...daemon, port, readHost, readImpID };

  const parent = await ctx.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  const child = await ctx.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
  });

  const parentHost = await ctx.readHost(getRecord(parent, 'session')['id']);

  expect(parentHost).toStrictEqual({
    name: expect.any(String),
    id: expect.any(String),
    issuer: expect.any(String),
  });

  expect(getRecord(child, 'session')['host']).toStrictEqual(parentHost);
});

test("it reads a live session's imp id after a daemon restart and restore", async () => {
  const port = createStubImpPort();

  const daemon = await startTestDaemon({
    options: (paths) => {
      const fakeClaude = createStubEchoClaude(paths.directory);

      return {
        adapter: buildMockAgentAdapter({ planSpawn: () => ({ bin: fakeClaude, args: [] }) }),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local-pty:test',
            provider: createLocalPTYProvider(),
          },
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              port,
              { guestDir: join(paths.directory, 'g') },
              { reconnectDelaysMs: [0, 0, 0], version: '1.0.0' },
            ),
          },
        ],
        defaultTarget: 'local',
      };
    },
  });

  const readHost = async (session: unknown) => {
    const got = await daemon.client.sendRequest('session.get', { session });

    return getRecord(got, 'session')['host'];
  };

  const readImpID = async (name: string) => {
    const imp = await port.readImp(name);

    invariant(imp !== null, `impd holds no imp ${name}`);

    return imp.id;
  };

  const ctx = { ...daemon, port, readHost, readImpID };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
    target: 'box',
    resume: 'agent-session-1',
  });

  const id = getRecord(spawned, 'session')['id'];
  const [name] = ctx.port.collectImpNames();

  invariant(name !== undefined, 'the spawn created no imp');

  await ctx.restart();

  const client = await ctx.openClient();

  await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const listed = await client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: true });
  });

  const got = await client.sendRequest('session.get', { session: id });
  const impID = await ctx.readImpID(name);

  expect(getRecord(got, 'session')['host']).toStrictEqual({
    name,
    id: impID,
    issuer: expect.any(String),
  });
});

test('it materializes a workspace on the host of an imp spawn and starts the session there', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const destination = join(ctx.directory, 'box', 'ws');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  const session = getRecord(spawned, 'session');
  const [imp] = ctx.port.collectImpNames();

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);

  expect(session).toMatchObject({
    locator: { targetID: 'box' },
    alive: true,
    workspace: { sha: ctx.sha },
  });

  expect<readonly unknown[]>(ctx.port.collectImpNames()).toStrictEqual([
    expect.stringMatching(/^atc-[a-z][\da-z]{9}$/u),
  ]);

  expect(
    ctx.port.calls.filter((call) =>
      call.endsWith(` sh ${join(ctx.directory, 'box')} ${destination}`),
    ),
  ).toStrictEqual([
    `exec.run ${imp} sh -c mkdir -p -- "$1" || exit 3\nmkdir -- "$2" && exit 0\nif [ -e "$2" ] || [ -L "$2" ]; then exit 4; fi\nexit 5 sh ${join(ctx.directory, 'box')} ${destination}`,
  ]);

  expect(
    ctx.port.calls.filter((call) => call.includes(destination) && call.includes('tar -x')),
  ).toStrictEqual([
    expect.toEndWith(`tar -x -z --no-same-owner -f - -C "$1"\n sh ${destination} 69`),
  ]);

  expect(ctx.port.sessionRequests.map((request) => request.kind)).toStrictEqual(['start']);
});

test('it materializes a git source without a cwd under the home of an imp and starts the session in it', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const home = join(ctx.directory, 'guest-home');
  const destination = join(home, '.local/share/atc/workspaces', 'upstream-main');

  mkdirSync(home, { recursive: true });

  ctx.port.setHomeDir(home);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);

  expect(getRecord(spawned, 'session')).toMatchObject({
    cwd: destination,
    repoRoot: destination,
    locator: { targetID: 'box' },
    alive: true,
  });

  expect(
    ctx.port.sessionRequests.flatMap((request) => (request.kind === 'start' ? [request.cwd] : [])),
  ).toStrictEqual([destination]);
});

test('it clones a git source inside the imp as a blobless clone and uploads nothing', async () => {
  const ctx = await setupTest();

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  // The upstream must allow filtered fetches, otherwise a blobless clone silently falls back to a full one.
  await $`git config uploadpack.allowFilter true`.env(ctx.env).cwd(ctx.upstream).quiet();

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const destination = join(ctx.directory, 'box', 'ws');

  await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  const filter = await $`git config remote.origin.partialclonefilter`
    .env(ctx.env)
    .cwd(destination)
    .text();

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);
  expect(filter.trim()).toBe('blob:none');
  expect(ctx.port.calls.filter((call) => call.includes('tar -x'))).toStrictEqual([]);
});

test('it clones inside the imp from the mirror that the cloneMirror service names, and keeps the repository URL as origin', async () => {
  const ctx = await setupTest();

  const mirror = join(ctx.directory, 'mirror.git');

  await $`git clone --quiet --bare ${ctx.upstream} ${mirror}`.env(ctx.env).quiet();

  const server = startGitHTTPServer(
    ctx.directory,
    {
      ...ctx.env,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'uploadpack.allowFilter',
      GIT_CONFIG_VALUE_0: 'true',
    },
    { open: true },
  );

  const stub = startStubCloneMirror(() =>
    Promise.resolve({ ok: true, url: `${server.url}mirror.git`, sha: ctx.sha, branch: 'main' }),
  );

  const provider = createImpProvider(
    ctx.port,
    { guestDir: join(ctx.directory, 'g'), cloneMirror: { socket: stub.socket } },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    provider.dispose();
  });

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [{ id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider }],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  const origin = await $`git config remote.origin.url`.env(ctx.env).cwd(destination).text();

  expect(stub.requests).toStrictEqual([{ url: ctx.upstream, ref: 'main' }]);

  // A request for info/refs is recorded even when the mirror lacks the repository, so only the
  // pack request and the absence of a fallback log show that the clone came from the mirror.
  expect(server.requests).toContain('/mirror.git/git-upload-pack');

  expect(daemon.logs.filter((line) => line.includes('falls back to the repository'))).toStrictEqual(
    [],
  );

  expect(origin.trim()).toBe(ctx.upstream);
});

test('it leaves a clone made inside the imp on its branch with a token-free origin and no hooks or reflogs', async () => {
  const ctx = await setupTest();

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  const branch = await $`git symbolic-ref --short HEAD`.env(ctx.env).cwd(destination).text();
  const head = await $`git rev-parse HEAD`.env(ctx.env).cwd(destination).text();
  const origin = await $`git config remote.origin.url`.env(ctx.env).cwd(destination).text();

  expect(branch.trim()).toBe('main');
  expect(head.trim()).toBe(ctx.sha);
  expect(origin.trim()).toBe(ctx.upstream);
  expect(readdirSync(join(destination, '.git', 'hooks'))).toStrictEqual([]);
  expect(existsSync(join(destination, '.git', 'logs'))).toBeFalse();
});

test('it times a clone made inside the imp as resolve-ref and guest-clone, with no clone, archive or transfer step', async () => {
  const ctx = await setupTest();

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  const line = daemon.logs.find((entry) =>
    /^atc: spawn of session \S+ on target 'box' took /u.test(entry),
  );

  invariant(line !== undefined);

  const steps = line
    .replace(/^.* took /u, '')
    .split(', ')
    .map((step) => step.split(' ')[0]);

  expect(steps).toIncludeAllMembers(['dir-create', 'resolve-ref', 'guest-clone', 'verify']);
  expect(steps).not.toIncludeAnyMembers(['clone', 'sanitize', 'archive', 'transfer']);
});

test('it uploads the workspace from the daemon and logs why when the imp cannot clone a repository the daemon reaches', async () => {
  const ctx = await setupTest();

  // Only the daemon's git config maps the URL to the repository; the imp's git has no such config.
  const gitConfig = join(ctx.directory, 'daemon-gitconfig');

  writeFileSync(
    gitConfig,
    `[url "${ctx.upstream}"]\n\tinsteadOf = http://127.0.0.1:9/acme/private.git\n`,
  );

  updateEnv('GIT_CONFIG_GLOBAL', gitConfig);

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const destination = join(ctx.directory, 'box', 'ws');

  await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: 'http://127.0.0.1:9/acme/private.git', ref: 'main' },
  });

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);

  expect<readonly unknown[]>(
    ctx.port.calls.filter((call) => call.includes('tar -x')),
  ).toStrictEqual([expect.stringContaining(` sh ${destination}`)]);

  expect<readonly unknown[]>(
    daemon.logs.filter((line) => line.includes('could not clone inside')),
  ).toStrictEqual([
    expect.stringMatching(
      /^atc: workspace for session \S+ could not clone inside its host, so the daemon uploads it: fatal: unable to access 'http:\/\/127\.0\.0\.1:9\/acme\/private\.git\/': /u,
    ),
  ]);
});

test('it clones inside the imp only after the broker grants of the session are bound there', async () => {
  const ctx = await setupTest();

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

  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: glmAdapter,
      adapters: [glmAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  const grant = ctx.port.calls.findIndex((call) => /^grants\.add \S+ glm$/u.test(call));
  const clone = ctx.port.calls.findIndex((call) => call.includes('--filter=blob:none'));

  expect(grant).toBeGreaterThan(-1);
  expect(clone).toBeGreaterThan(grant);
});

test('it refuses a git source with submodules inside the imp as has_submodules without uploading it', async () => {
  const ctx = await setupTest();

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  writeFileSync(
    join(ctx.work, '.gitmodules'),
    '[submodule "lib"]\n\tpath = lib\n\turl = https://example.com/lib.git\n',
  );

  await $`git add .gitmodules && git commit -q -m submodules && git push -q origin main`
    .env(ctx.env)
    .cwd(ctx.work)
    .quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  await expect(spawn).rejects.toMatchObject({ code: 'has_submodules' });

  expect(ctx.port.calls.filter((call) => call.includes('tar -x'))).toStrictEqual([]);
});

test('it refuses a git source that tracks paths through Git LFS inside the imp as lfs_unsupported without uploading it', async () => {
  const ctx = await setupTest();

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  writeFileSync(join(ctx.work, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
  writeFileSync(join(ctx.work, 'model.bin'), 'pointer\n');

  await $`git add .gitattributes model.bin && git commit -q -m lfs && git push -q origin main`
    .env(ctx.env)
    .cwd(ctx.work)
    .quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'git', url: ctx.upstream, ref: 'main' },
  });

  await expect(spawn).rejects.toMatchObject({
    code: 'lfs_unsupported',
    data: { count: 1, paths: ['model.bin'] },
  });

  expect(ctx.port.calls.filter((call) => call.includes('tar -x'))).toStrictEqual([]);
});

test('it lands concurrent sub-sessions of one repository without a cwd side by side on their shared imp', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const home = join(ctx.directory, 'guest-home');
  const base = join(home, '.local/share/atc/workspaces', 'upstream-main');

  mkdirSync(home, { recursive: true });

  ctx.port.setHomeDir(home);

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const workspace = { kind: 'git', url: ctx.upstream, ref: 'main' };

  const spawned = await Promise.all([
    daemon.client.sendRequest('session.spawn', {
      agent: 'glm',
      target: 'box',
      parent: parentID,
      workspace,
    }),
    daemon.client.sendRequest('session.spawn', {
      agent: 'glm',
      target: 'box',
      parent: parentID,
      workspace,
    }),
  ]);

  const dirs = spawned.map((answer) => getRecord(answer, 'session')['cwd']);

  expect(dirs).toIncludeSameMembers([base, `${base}-2`]);
  expect(readFileSync(join(base, 'README.md'), 'utf8')).toBe(committed);
  expect(readFileSync(join(`${base}-2`, 'README.md'), 'utf8')).toBe(committed);
});

test('it lands one of two concurrent sub-sessions without a cwd at the base of an absolute root on their shared imp', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();
  const root = join(ctx.directory, 'orchard-roots');

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter, glmAdapter],
      workspaceRoots: { root, targetRoots: new Map() },
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  const home = join(ctx.directory, 'guest-home');
  const base = join(root, 'upstream-main');

  mkdirSync(home, { recursive: true });

  ctx.port.setHomeDir(home);

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const workspace = { kind: 'git', url: ctx.upstream, ref: 'main' };
  const baseHold = ctx.port.startCommandHold(` sh ${base}`);
  let landed = 0;

  const spawning = Promise.all(
    [0, 1].map(async () => {
      const answer = await daemon.client.sendRequest('session.spawn', {
        agent: 'glm',
        target: 'box',
        parent: parentID,
        workspace,
      });

      landed += 1;

      return answer;
    }),
  );

  await waitFor(() => {
    expect(ctx.port.countHeldCommands()).toBe(2);
  });

  baseHold.stop();

  const nextHold = ctx.port.startCommandHold(` sh ${base}-2`);

  await waitFor(() => {
    expect(landed + ctx.port.countHeldCommands()).toBe(2);
  });

  nextHold.stop();

  const spawned = await spawning;

  const dirs = spawned.map((answer) => getRecord(answer, 'session')['cwd']);

  expect(dirs).toIncludeSameMembers([base, `${base}-2`]);
});

test('it materializes a workspace for a local spawn on the daemon host and starts the session there', async () => {
  const ctx = await setupTest();

  // The broker sign-in of `glm` and `unsigned` needs impd's token to
  // manage `atc-*` imps and grant `glm`, and impd to hold `glm`.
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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const destination = join(ctx.directory, 'local', 'ws');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'local',
    workspace: { kind: 'path', path: ctx.work },
  });

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);

  expect(getRecord(spawned, 'session')).toMatchObject({
    locator: { targetID: 'local' },
    alive: true,
    workspace: { sha: ctx.sha },
  });

  expect(ctx.port.calls).toStrictEqual([]);
});

test('it refuses a workspace sub-session under a revoked parent before resolving its source or touching impd', async () => {
  const ctx = await setupTest();

  // The broker sign-in of `glm` and `unsigned` needs impd's token to
  // manage `atc-*` imps and grant `glm`, and impd to hold `glm`.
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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);

  await daemon.client.sendRequest('session.auth.revoke', { session: parentID });

  ctx.port.calls.length = 0;

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'child'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: join(ctx.directory, 'missing') },
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');
  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const rows = await store.readMaterializations();

  await expect(spawn).rejects.toMatchObject({ code: 'auth_blocked', data: { state: 'revoked' } });

  expect(ctx.port.calls.filter((call) => !call.startsWith('leases.renew'))).toStrictEqual([]);
  expect(listed['sessions']).toStrictEqual([expect.objectContaining({ id: parentID })]);
  expect(rows).toStrictEqual([]);
});

test('it materializes a workspace sub-session on the host of a ready parent and starts it there', async () => {
  const ctx = await setupTest();

  // The broker sign-in needs impd's token to
  // manage `atc-*` imps and grant `glm`, and impd to hold `glm`.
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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const destination = join(ctx.directory, 'box', 'child');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);

  expect(getRecord(spawned, 'session')).toMatchObject({
    alive: true,
    workspace: { sha: ctx.sha },
  });

  expect<readonly unknown[]>(ctx.port.collectImpNames()).toStrictEqual([expect.toBeString()]);
});

test('it destroys the host of its own that a spawn readied when its workspace fails there', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  mkdirSync(destination, { recursive: true });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_exists' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toBeString(),
  ]);

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it takes back the imp and binding a brokered spawn provisioned when its workspace fails there', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  mkdirSync(destination, { recursive: true });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const rows = await store.readAuthBindings();

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_exists' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toBeString(),
  ]);

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(rows).toStrictEqual([]);
});

test('it takes back the imp and binding of a brokered spawn whose start is refused, without removing its checkout first', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter, glmAdapter],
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
    }),
  });

  ctx.port.startBrokerFailure();
  ctx.port.setCommandFailure('-mindepth');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const rows = await store.readAuthBindings();

  await expect(spawn).rejects.toMatchObject({ code: 'broker_not_ready' });

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(rows).toStrictEqual([]);
});

test("it leaves a parent running on its host when a sub-session's workspace fails there", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const destination = join(ctx.directory, 'box', 'child');

  mkdirSync(destination, { recursive: true });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  const [imp] = ctx.port.collectImpNames();

  await expect(spawn).rejects.toMatchObject({ code: 'workspace_exists' });

  expect(ctx.port.findState(String(imp))).toBe('running');

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id: parentID, alive: true })],
  });
});

test('it destroys the host of its own that a plain workspace spawn readied when its agent is not signed in there', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'unsigned-plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawn).rejects.toMatchObject({ code: 'auth_not_configured' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toStartWith('imps.create '),
  ]);

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it answers outcome_unknown for a workspace spawn whose host it cannot take back after a failed sign-in check', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'unsigned',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await expect(spawn).rejects.toMatchObject({ code: 'outcome_unknown' });
});

test('it keeps the key of a workspace spawn whose host it cannot take back as outcome_unknown, so a retry creates no imp', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'unsigned',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([failed]);

  const retried = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'unsigned',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await retried.catch(() => null);

  await expect(failed).rejects.toMatchObject({ code: 'outcome_unknown' });
  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toStartWith('imps.create '),
  ]);
});

test('it refuses a workspace spawn whose host fails its sign-in check and takes the host back', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'unsigned',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await spawn.catch(() => null);

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const rows = await store.readAuthBindings();

  await expect(spawn).rejects.toMatchObject({ code: 'auth_not_configured' });

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(rows).toStrictEqual([]);
});

test("it refuses a sub-session workspace inside its parent's directory before claiming or transferring anything", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);

  ctx.port.calls.length = 0;

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.work, 'new'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_overlap',
    data: { session: parentID, directory: join(ctx.work, 'new') },
  });

  expect(ctx.port.calls.filter((call) => call.startsWith('exec.run'))).toStrictEqual([]);
});

test("it materializes a sub-session workspace beside its parent's directory on the shared host", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const destination = join(ctx.directory, 'sibling');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);

  expect(getRecord(spawned, 'session')).toMatchObject({
    alive: true,
    workspace: { sha: ctx.sha },
  });
});

test('it refuses a git workspace whose credential variable is unset before touching impd', async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(dirname(ctx.upstream), ctx.env);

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      gitCredentials: new Map([['ATC_TEST_WORKSPACE_TOKEN', [new URL(server.url).host]]]),
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  updateEnv('ATC_TEST_WORKSPACE_TOKEN', undefined);

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: {
      kind: 'git',
      url: `${server.url}upstream.git`,
      ref: 'main',
      credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_TOKEN' },
    },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'credential_missing',
    data: { phase: 'resolving' },
  });

  expect(ctx.port.calls).toStrictEqual([]);
});

test('it materializes a git workspace on an imp host when its credential variable is set', async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(dirname(ctx.upstream), ctx.env);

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      gitCredentials: new Map([['ATC_TEST_WORKSPACE_TOKEN', [new URL(server.url).host]]]),
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  updateEnv('ATC_TEST_WORKSPACE_TOKEN', 'workspace-token');

  const destination = join(ctx.directory, 'box', 'ws');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: {
      kind: 'git',
      url: `${server.url}upstream.git`,
      ref: 'main',
      credentialRef: { kind: 'env', name: 'ATC_TEST_WORKSPACE_TOKEN' },
    },
  });

  expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe(committed);

  expect(getRecord(spawned, 'session')).toMatchObject({
    alive: true,
    workspace: { sha: ctx.sha },
  });
});

test('it claims the directory of a workspace sub-session on the shared host before it unpacks there', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop,
  // waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  void Promise.allSettled([
    daemon.client.sendRequest('session.spawn', {
      cwd: outer,
      agent: 'glm',
      target: 'box',
      parent: getRecord(parent, 'session')['id'],
      workspace: { kind: 'path', path: ctx.work },
    }),
  ]);

  const held = await tarHold.entered;

  expect(held).toEndWith(` sh ${outer} 69`);
  expect(ctx.port.calls).toContainEqual(expect.toEndWith(` sh ${dirname(outer)} ${outer}`));
  expect(existsSync(outer)).toBeTrue();
});

test('it claims the directory of a workspace sub-session under the home of the shared host before it unpacks there', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const home = join(ctx.directory, 'box');

  mkdirSync(home, { recursive: true });

  ctx.port.setHomeDir(home);

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const outer = join(home, 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  void Promise.allSettled([
    daemon.client.sendRequest('session.spawn', {
      cwd: outer,
      agent: 'glm',
      target: 'box',
      parent: getRecord(parent, 'session')['id'],
      workspace: { kind: 'path', path: ctx.work },
    }),
  ]);

  const held = await tarHold.entered;

  expect(held).toEndWith(` sh ${outer} 69`);
  expect(ctx.port.calls).toContainEqual(expect.toEndWith(` sh ${dirname(outer)} ${outer}`));
  expect(existsSync(outer)).toBeTrue();
});

test('it refuses a workspace spawn inside another one still materializing on the shared host before its first mkdir', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const inner = join(outer, 'b');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  const innerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: inner,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  const innerSettled = Promise.allSettled([innerSpawn]);

  await waitFor(() => {
    expect([
      Bun.peek.status(innerSpawn),
      ...ctx.port.calls.filter((call) => call.endsWith(` sh ${dirname(inner)} ${inner}`)),
    ]).not.toStrictEqual(['pending']);
  });

  tarHold.stop();

  await Promise.allSettled([outerSpawn, innerSettled]);

  await expect(innerSpawn).rejects.toMatchObject({
    code: 'workspace_overlap',
    data: { directory: inner },
  });

  await expect(outerSpawn).resolves.toContainKey('session');

  expect(
    ctx.port.calls.filter((call) => call.endsWith(` sh ${dirname(inner)} ${inner}`)),
  ).toStrictEqual([]);
});

test('it materializes concurrent workspace spawns into sibling directories on the shared host', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const first = join(ctx.directory, 'box', 'a');
  const second = join(ctx.directory, 'box', 'b');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const spawns = [first, second].map((cwd) =>
    daemon.client.sendRequest('session.spawn', {
      cwd,
      agent: 'glm',
      target: 'box',
      parent: parentID,
      workspace: { kind: 'path', path: ctx.work },
    }),
  );

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.includes('tar -x'))).toHaveLength(2);
  });

  tarHold.stop();

  const spawned = await Promise.all(spawns);

  expect(spawned.map((answer) => getRecord(answer, 'session')['alive'])).toStrictEqual([
    true,
    true,
  ]);

  expect(
    [first, second].map((directory) => readFileSync(join(directory, 'README.md'), 'utf8')),
  ).toStrictEqual([committed, committed]);
});

test("it keeps another session's files inside its directory when a workspace spawn rolls back on the shared host", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn waiting and block the daemon's stop.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  const nested = daemon.client.sendRequest('session.spawn', {
    cwd: join(outer, 'b'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await nested.catch(() => null);

  mkdirSync(join(outer, 'inner'));
  writeFileSync(join(outer, 'inner', 'keep.txt'), 'kept\n');
  symlinkSync(outer, join(ctx.directory, 'alias'));

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'alias', 'inner'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  await outerSpawn.catch(() => null);

  await expect(outerSpawn).rejects.toMatchObject({ code: 'transfer_failed' });

  expect(readFileSync(join(outer, 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
});

test('it refuses a plain sub-session inside a workspace still materializing on the shared host', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  const refused = daemon.client.sendRequest('session.spawn', {
    cwd: join(outer, 'b'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await refused.catch(() => null);

  tarHold.stop();

  await outerSpawn.catch(() => null);

  await expect(refused).rejects.toMatchObject({
    code: 'workspace_overlap',
    data: { directory: join(outer, 'b') },
  });

  await expect(outerSpawn).resolves.toContainKey('session');
});

test('it keeps the files of a plain sub-session still starting through a symlink when a workspace rolls back', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  mkdirSync(join(outer, 'inner'));
  writeFileSync(join(outer, 'inner', 'keep.txt'), 'kept\n');
  symlinkSync(outer, join(ctx.directory, 'alias'));

  const leasesBefore = ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length;

  ctx.port.startLeaseHold();

  const plain = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'alias', 'inner'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(
      ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length,
    ).toBeGreaterThan(leasesBefore);
  });

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  await outerSpawn.catch(() => null);

  ctx.port.stopLeaseHold();

  await plain.catch(() => null);

  await expect(outerSpawn).rejects.toMatchObject({ code: 'transfer_failed' });
  await expect(plain).resolves.toContainKey('session');

  expect(readFileSync(join(outer, 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
});

test('it refuses a plain sub-session on the shared host while a workspace rollback removes its directory', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  void Promise.allSettled([outerSpawn]);
  symlinkSync(outer, join(ctx.directory, 'alias'));

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();
  ctx.port.startCommandHold('find . -mindepth');

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.includes('find . -mindepth'))).not.toBeEmpty();
  });

  const refused = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'alias', 'inner'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await refused.catch(() => null);

  await expect(refused).rejects.toMatchObject({ code: 'workspace_overlap' });
});

test('it starts a plain sub-session on the shared host once a workspace rollback that refused one has removed its directory', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep the daemon's stop waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  symlinkSync(outer, join(ctx.directory, 'alias'));

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  const removalHold = ctx.port.startCommandHold('find . -mindepth');

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.includes('find . -mindepth'))).not.toBeEmpty();
  });

  const refused = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'alias', 'inner'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await refused.catch(() => null);

  removalHold.stop();
  ctx.port.setCommandFailure(null);

  await outerSpawn.catch(() => null);

  const after = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await expect(outerSpawn).rejects.toMatchObject({ code: 'transfer_failed' });
  await expect(refused).rejects.toMatchObject({ code: 'workspace_overlap' });

  expect(getRecord(after, 'session')['alive']).toBe(true);
  expect(existsSync(outer)).toBe(false);
});

test('it keeps the files of a relative plain sub-session still starting when a workspace rolls back', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const home = join(ctx.directory, 'box');

  mkdirSync(home, { recursive: true });

  ctx.port.setHomeDir(home);

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(home, 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  mkdirSync(join(outer, 'inner'));
  writeFileSync(join(outer, 'inner', 'keep.txt'), 'kept\n');

  const leasesBefore = ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length;

  ctx.port.startLeaseHold();

  const plain = daemon.client.sendRequest('session.spawn', {
    cwd: 'a/inner',
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(
      ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length,
    ).toBeGreaterThan(leasesBefore);
  });

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  await outerSpawn.catch(() => null);

  ctx.port.setCommandFailure(null);
  ctx.port.stopLeaseHold();

  await plain.catch(() => null);

  await expect(outerSpawn).rejects.toMatchObject({ code: 'transfer_failed' });
  await expect(plain).resolves.toContainKey('session');

  expect(readFileSync(join(outer, 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
});

test('it keeps its directory when a workspace rollback cannot resolve a plain sub-session still starting', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  mkdirSync(join(outer, 'inner'));
  writeFileSync(join(outer, 'inner', 'keep.txt'), 'kept\n');
  symlinkSync(outer, join(ctx.directory, 'alias'));

  const leasesBefore = ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length;

  ctx.port.startLeaseHold();

  const plain = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'alias', 'inner'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(
      ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length,
    ).toBeGreaterThan(leasesBefore);
  });

  const resolvesBefore = ctx.port.calls.filter((call) => call.includes('pwd -P')).length;

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  const resolveHold = ctx.port.startCommandHold('pwd -P');

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.includes('pwd -P')).length).toBeGreaterThan(
      resolvesBefore,
    );
  });

  ctx.port.setCommandFailure(join(ctx.directory, 'alias'));
  resolveHold.stop();

  await outerSpawn.catch(() => null);

  ctx.port.setCommandFailure(null);
  ctx.port.stopLeaseHold();

  await plain.catch(() => null);

  await expect(outerSpawn).rejects.toMatchObject({ data: { leftDir: outer } });
  await expect(plain).resolves.toContainKey('session');

  expect(readFileSync(join(outer, 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
});

test('it keeps its directory when a workspace rollback cannot resolve a relative plain sub-session still starting', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const home = join(ctx.directory, 'box');

  mkdirSync(home, { recursive: true });

  ctx.port.setHomeDir(home);

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(home, 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  mkdirSync(join(outer, 'inner'));
  writeFileSync(join(outer, 'inner', 'keep.txt'), 'kept\n');

  const leasesBefore = ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length;

  ctx.port.startLeaseHold();

  const plain = daemon.client.sendRequest('session.spawn', {
    cwd: 'a/inner',
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(
      ctx.port.calls.filter((call) => call.startsWith('leases.acquire')).length,
    ).toBeGreaterThan(leasesBefore);
  });

  const resolvesBefore = ctx.port.calls.filter((call) => call.includes('pwd -P')).length;

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  const resolveHold = ctx.port.startCommandHold('pwd -P');

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.includes('pwd -P')).length).toBeGreaterThan(
      resolvesBefore,
    );
  });

  ctx.port.setCommandFailure(' sh .');
  resolveHold.stop();

  await outerSpawn.catch(() => null);

  ctx.port.setCommandFailure(null);
  ctx.port.stopLeaseHold();

  await plain.catch(() => null);

  await expect(outerSpawn).rejects.toMatchObject({ data: { leftDir: outer } });
  await expect(plain).resolves.toContainKey('session');

  expect(readFileSync(join(outer, 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
});

test('it removes its directory when a workspace rollback meets a listed relative directory removed outside it', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const home = join(ctx.directory, 'box');

  mkdirSync(join(home, 'scratchpad'), { recursive: true });

  ctx.port.setHomeDir(home);

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];

  await daemon.client.sendRequest('session.spawn', {
    cwd: 'scratchpad',
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  rmSync(join(home, 'scratchpad'), { recursive: true });

  const outer = join(home, 'a');

  ctx.port.setCommandFailure('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await outerSpawn.catch(() => null);

  await expect(outerSpawn).rejects.toMatchObject({ code: 'transfer_failed' });
  await expect(outerSpawn).rejects.not.toMatchObject({ data: { leftDir: expect.toBeString() } });

  expect(existsSync(outer)).toBeFalse();
});

test('it starts a plain sub-session beside a workspace still materializing on the shared host', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  const plain = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  tarHold.stop();

  await outerSpawn.catch(() => null);

  expect(getRecord(plain, 'session')['alive']).toBeTrue();

  await expect(outerSpawn).resolves.toContainKey('session');
});

test('it removes the directory it claimed when a workspace spawn rolls back on the shared host', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const outer = join(ctx.directory, 'box', 'a');

  ctx.port.setCommandFailure('tar -x');

  const hold = ctx.port.startCommandHold('tar -x');

  registerTestCleanup(() => {
    hold.stop();
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  await hold.entered;

  const claimedAtHold = existsSync(outer);

  hold.stop();

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'transfer_failed' });

  expect(claimedAtHold).toBeTrue();
  expect(existsSync(outer)).toBeFalse();
});

test('it gives back the directory a rolled-back workspace spawn claimed, so a retry materializes there', async () => {
  const ctx = await setupTest();

  // The broker sign-in of `glm` and `unsigned` needs impd's token to manage `atc-*` imps and grant `glm`, and impd to hold `glm`.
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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  ctx.port.setCommandFailure('tar -x');

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'a'),
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  await Promise.allSettled([failed]);

  ctx.port.setCommandFailure(null);

  const parentID = getRecord(parent, 'session')['id'];

  const retried = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'a'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await expect(failed).rejects.toMatchObject({ code: 'transfer_failed' });

  expect(getRecord(retried, 'session')['alive']).toBeTrue();
});

test("it removes a sub-session's checkout but keeps its parent and the files beside it when its start fails on the shared host", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const destination = join(ctx.directory, 'box', 'child');
  const [imp] = ctx.port.collectImpNames();

  mkdirSync(join(ctx.directory, 'box'));
  writeFileSync(join(ctx.directory, 'box', 'beside.txt'), 'kept\n');

  ctx.port.startBrokerFailure();

  const hold = ctx.port.startCommandHold('rev-parse');

  registerTestCleanup(() => {
    hold.stop();
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await hold.entered;

  const checkedOutAtHold = existsSync(destination);

  hold.stop();

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawn).rejects.toMatchObject({ code: 'broker_not_ready' });

  expect(checkedOutAtHold).toBeTrue();
  expect(existsSync(destination)).toBe(false);
  expect(readFileSync(join(ctx.directory, 'box', 'beside.txt'), 'utf8')).toBe('kept\n');
  expect(readFileSync(join(ctx.work, 'README.md'), 'utf8')).toBe(committed);
  expect<readonly unknown[]>(ctx.port.collectImpNames()).toStrictEqual([imp]);
  expect(ctx.port.findState(String(imp))).toBe('running');

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id: parentID, alive: true })],
  });
});

test('it spawns a sub-session again on the shared host after its failed start removed its checkout', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const [imp] = ctx.port.collectImpNames();

  mkdirSync(join(ctx.directory, 'box'));
  writeFileSync(join(ctx.directory, 'box', 'beside.txt'), 'kept\n');

  ctx.port.startBrokerFailure();

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'child'),
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  await Promise.allSettled([failed]);

  ctx.port.stopBrokerFailure();

  const parentID = getRecord(parent, 'session')['id'];

  const retried = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'child'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  const retriedID = getRecord(retried, 'session')['id'];

  const after = await daemon.client.sendRequest('session.list');

  await expect(failed).rejects.toMatchObject({ code: 'broker_not_ready' });

  expect(readFileSync(join(ctx.directory, 'box', 'beside.txt'), 'utf8')).toBe('kept\n');
  expect(readFileSync(join(ctx.work, 'README.md'), 'utf8')).toBe(committed);
  expect<readonly unknown[]>(ctx.port.collectImpNames()).toStrictEqual([imp]);
  expect(ctx.port.findState(String(imp))).toBe('running');
  expect(getRecord(retried, 'session')['alive']).toBe(true);

  expect(after).toStrictEqual({
    sessions: expect.toIncludeSameMembers([
      expect.objectContaining({ id: parentID, alive: true }),
      expect.objectContaining({ id: retriedID, alive: true }),
    ]),
  });
});

test("it removes a sub-session's checkout on its parent's sleeping host when its start fails there, then lets the host sleep again", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const [imp] = ctx.port.collectImpNames();
  const destination = join(ctx.directory, 'box', 'child');

  ctx.port.suspendWithForce(String(imp));

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({
      sessions: [{ id: parentID, lifecycle: { vm: 'asleep' } }],
    });
  });

  const stateBeforeSpawn = ctx.port.findState(String(imp));
  const callsBeforeSpawn = ctx.port.calls.length;

  ctx.port.startBrokerFailure();

  const hold = ctx.port.startCommandHold('rev-parse');

  registerTestCleanup(() => {
    hold.stop();
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await hold.entered;

  const checkedOutAtHold = existsSync(destination);

  hold.stop();

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'broker_not_ready' });

  expect(checkedOutAtHold).toBeTrue();
  expect(existsSync(destination)).toBe(false);
  expect(stateBeforeSpawn).toBe('sleeping');

  expect(
    ctx.port.calls
      .slice(callsBeforeSpawn)
      .filter((call) => call.startsWith(`leases.acquire ${imp} `) || call === `imps.sleep ${imp}`),
  ).toStrictEqual([expect.toStartWith(`leases.acquire ${imp} `), `imps.sleep ${imp}`]);

  expect(ctx.port.findState(String(imp))).toBe('sleeping');
});

test("it answers outcome_unknown and logs the path of a sub-session's checkout it cannot remove when its start fails on the shared host", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const destination = join(ctx.directory, 'box', 'child');

  ctx.port.startBrokerFailure();
  ctx.port.setCommandFailure('-mindepth');

  const params = {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  };

  const first = daemon.client.sendRequest('session.spawn', params);

  await first.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(first).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(existsSync(join(destination, 'README.md'))).toBe(true);

  expect(daemon.logs.filter((line) => line.startsWith(`atc: left ${destination} `))).toStrictEqual([
    expect.toEndWith('; remove it by hand'),
  ]);

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id: parentID, alive: true })],
  });
});

test("it keeps the key of a sub-session's checkout it cannot remove, so a retry is answered outcome_unknown", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  ctx.port.startBrokerFailure();
  ctx.port.setCommandFailure('-mindepth');

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'child'),
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([failed]);

  const parentID = getRecord(parent, 'session')['id'];
  const destination = join(ctx.directory, 'box', 'child');

  const retried = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await retried.catch(() => null);

  await expect(failed).rejects.toMatchObject({ code: 'outcome_unknown' });
  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(daemon.logs.filter((line) => line.startsWith(`atc: left ${destination} `))).toStrictEqual([
    expect.toEndWith('; remove it by hand'),
  ]);
});

test("it keeps the claim on a sub-session's checkout it cannot remove, so a spawn inside it is refused", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  ctx.port.startBrokerFailure();
  ctx.port.setCommandFailure('-mindepth');

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'child'),
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([failed]);

  const parentID = getRecord(parent, 'session')['id'];
  const destination = join(ctx.directory, 'box', 'child');

  const inside = daemon.client.sendRequest('session.spawn', {
    cwd: join(destination, 'inner'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await inside.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(failed).rejects.toMatchObject({ code: 'outcome_unknown' });
  await expect(inside).rejects.toMatchObject({ code: 'workspace_overlap' });

  expect(existsSync(join(destination, 'README.md'))).toBe(true);

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id: parentID, alive: true })],
  });
});

test("it refuses a workspace destination that a symlink places inside its parent's directory before claiming it", async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  symlinkSync(ctx.work, join(ctx.directory, 'alias'));

  const destination = join(ctx.directory, 'alias', 'new');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_overlap',
    data: { directory: destination },
  });

  expect(
    ctx.port.calls.filter(
      (call) =>
        call.endsWith(` sh ${dirname(destination)} ${destination}`) || call.includes('tar -x'),
    ),
  ).toStrictEqual([]);
});

test("it refuses a workspace destination inside its parent's relative directory as the host resolves it", async () => {
  const ctx = await setupTest();

  // The broker sign-in needs impd's token to manage `atc-*` imps and grant `glm`, and impd to hold `glm`.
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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const home = join(ctx.directory, 'home');

  mkdirSync(join(home, 'proj'), { recursive: true });

  ctx.port.setHomeDir(home);

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: 'proj',
    agent: 'glm',
    target: 'box',
  });

  const destination = join(home, 'proj', 'new');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'workspace_overlap',
    data: { directory: destination },
  });

  expect(
    ctx.port.calls.filter(
      (call) =>
        call.endsWith(` sh ${dirname(destination)} ${destination}`) || call.includes('tar -x'),
    ),
  ).toStrictEqual([]);
});

test('it materializes a workspace through a symlinked directory that leads away from its parent', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  mkdirSync(join(ctx.directory, 'elsewhere'));
  symlinkSync(join(ctx.directory, 'elsewhere'), join(ctx.directory, 'link'));

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'link', 'new'),
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  expect(getRecord(spawned, 'session')['alive']).toBe(true);

  expect(readFileSync(join(ctx.directory, 'elsewhere', 'new', 'README.md'), 'utf8')).toBe(
    committed,
  );
});

test('it answers outcome_unknown for a workspace spawn whose own host it cannot destroy after its workspace fails', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const destination = join(ctx.directory, 'box', 'ws');

  mkdirSync(destination, { recursive: true });

  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await expect(spawn).rejects.toMatchObject({ code: 'outcome_unknown' });
});

test('it keeps the key of a workspace spawn whose own host it cannot destroy as outcome_unknown, so a retry creates no imp', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  mkdirSync(join(ctx.directory, 'box', 'ws'), { recursive: true });

  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([failed]);

  const retried = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await retried.catch(() => null);

  await expect(failed).rejects.toMatchObject({ code: 'outcome_unknown' });
  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toStartWith('imps.create '),
  ]);
});

test('it answers outcome_unknown for a spawn whose failed readying leaves an imp it cannot destroy', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  ctx.port.setAcquireFailure(0, 'INTERNAL_SERVER_ERROR');
  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await expect(spawn).rejects.toMatchObject({ code: 'outcome_unknown' });
});

test('it keeps the key of a spawn whose failed readying leaves an imp it cannot destroy as outcome_unknown, so a retry creates no imp', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  ctx.port.setAcquireFailure(0, 'INTERNAL_SERVER_ERROR');
  ctx.port.setDestroyFailure('INTERNAL_SERVER_ERROR');

  const failed = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await Promise.allSettled([failed]);

  const retried = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await retried.catch(() => null);

  await expect(failed).rejects.toMatchObject({ code: 'outcome_unknown' });
  await expect(retried).rejects.toMatchObject({ code: 'outcome_unknown' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create'))).toStrictEqual([
    expect.toStartWith('imps.create '),
  ]);
});

test('it refuses a spawn whose readying fails and destroys the imp the readying created', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  ctx.port.setAcquireFailure(0, 'INTERNAL_SERVER_ERROR');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'ws'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    idempotencyKey: 'k-1',
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'host_unavailable' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.create '))).toStrictEqual([
    expect.toStartWith('imps.create atc-'),
  ]);

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
});

test('it keeps the files of a session listed inside its directory while a workspace rollback resolves the host', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn waiting and block the daemon's stop.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const outer = join(ctx.directory, 'box', 'a');
  const tarHold = ctx.port.startCommandHold('tar -x');

  const outerSpawn = daemon.client.sendRequest('session.spawn', {
    cwd: outer,
    agent: 'glm',
    target: 'box',
    parent: parentID,
    workspace: { kind: 'path', path: ctx.work },
  });

  await tarHold.entered;

  mkdirSync(join(outer, 'inner'));
  writeFileSync(join(outer, 'inner', 'keep.txt'), 'kept\n');

  ctx.port.setCommandFailure('tar -x');

  const resolvesBefore = ctx.port.calls.filter((call) => call.includes('pwd -P')).length;

  tarHold.stop();

  const resolveHold = ctx.port.startCommandHold('pwd -P');

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.includes('pwd -P')).length).toBeGreaterThan(
      resolvesBefore,
    );
  });

  // The directory is reached through a symlink, since a plain spawn naming a
  // path inside a workspace still materializing is refused.
  symlinkSync(outer, join(ctx.directory, 'alias'));

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'alias', 'inner'),
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  resolveHold.stop();

  await outerSpawn.catch(() => null);

  await expect(outerSpawn).rejects.toMatchObject({ code: 'transfer_failed' });

  expect(readFileSync(join(outer, 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
});

test('it refuses a workspace cwd with a dot-dot segment before touching impd', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: `${ctx.directory}/alias/../new`,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'bad_args' });

  expect(ctx.port.calls).toStrictEqual([]);
});

test('it refuses a workspace cwd with a control character before touching impd', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'box', 'new\n'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'bad_args' });

  expect(ctx.port.calls).toStrictEqual([]);
});

test('it materializes a workspace through a symlink to a directory whose name ends in a newline beside its parent', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  const committed = await $`git show ${ctx.sha}:README.md`.env(ctx.env).cwd(ctx.work).text();

  const busy = join(ctx.directory, 'busy');

  mkdirSync(join(busy, 'sub'), { recursive: true });
  mkdirSync(join(busy, 'sub\n'));
  symlinkSync(join(busy, 'sub\n'), join(ctx.directory, 'alias'));

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: join(busy, 'sub'),
    agent: 'glm',
    target: 'box',
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'alias', 'new'),
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
    workspace: { kind: 'path', path: ctx.work },
  });

  expect(getRecord(spawned, 'session')['alive']).toBe(true);
  expect(readFileSync(join(busy, 'sub\n', 'new', 'README.md'), 'utf8')).toBe(committed);
  expect(existsSync(join(busy, 'sub', 'new'))).toBe(false);
});

test('it removes only the directory it created when a symlink in the requested path changes before a rollback', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop, waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const safe = join(ctx.directory, 'safe');
  const busy = join(ctx.directory, 'busy');
  const alias = join(ctx.directory, 'alias');

  mkdirSync(safe);
  mkdirSync(join(busy, 'new', 'inner'), { recursive: true });
  writeFileSync(join(busy, 'new', 'inner', 'keep.txt'), 'kept\n');
  symlinkSync(safe, alias);

  const tarHold = ctx.port.startCommandHold('tar -x');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(alias, 'new'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await waitFor(() => {
    expect(existsSync(join(safe, 'new'))).toBeTrue();
  });

  rmSync(alias);
  symlinkSync(busy, alias);

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'transfer_failed' });
  await expect(spawn).rejects.not.toMatchObject({ data: { leftDir: expect.toBeString() } });

  expect(readFileSync(join(busy, 'new', 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
  expect(existsSync(join(safe, 'new'))).toBe(false);
});

test('it leaves its directory and reports it when the directory it created no longer resolves to itself before a rollback', async () => {
  const ctx = await setupTest();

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

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });
  const glmAdapter = buildStubBrokeredGatewayAdapter();

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [
        plainAdapter,
        glmAdapter,
        { ...glmAdapter, id: 'unsigned', planAuthCheck: () => ['false'] },
        buildMockAgentAdapter({ id: 'unsigned-plain', planAuthCheck: () => ['false'] }),
      ],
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
    }),
  });

  // A held command or lease would keep a spawn, and so the daemon's stop,
  // waiting.
  registerTestCleanup(() => {
    ctx.port.stopCommandHold();
    ctx.port.stopLeaseHold();
  });

  const safe = join(ctx.directory, 'safe');
  const busy = join(ctx.directory, 'busy');

  mkdirSync(safe);
  mkdirSync(join(busy, 'new', 'inner'), { recursive: true });
  writeFileSync(join(busy, 'new', 'inner', 'keep.txt'), 'kept\n');

  const tarHold = ctx.port.startCommandHold('tar -x');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(safe, 'new'),
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await waitFor(() => {
    expect(existsSync(join(safe, 'new'))).toBeTrue();
  });

  renameSync(safe, join(ctx.directory, 'safe-old'));
  symlinkSync(busy, safe);

  ctx.port.setCommandFailure('tar -x');
  tarHold.stop();

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({
    code: 'transfer_failed',
    data: { leftDir: join(safe, 'new') },
  });

  expect(readFileSync(join(busy, 'new', 'inner', 'keep.txt'), 'utf8')).toBe('kept\n');
  expect(existsSync(join(ctx.directory, 'safe-old', 'new'))).toBe(true);
});

test('it refuses a workspace spawn on an imp without gzip with a transfer error that names gzip', async () => {
  const ctx = await setupTest();

  const plainAdapter = buildMockAgentAdapter({ id: 'plain' });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-workspace-daemon-',
    options: () => ({
      gitTransports: ['https', 'ssh', 'http', 'file'],
      adapter: plainAdapter,
      adapters: [plainAdapter],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
    }),
  });

  const bin = join(ctx.directory, 'bin');

  mkdirSync(bin);

  for (const tool of ['sh', 'mkdir', 'tar', 'rm', 'git', 'env']) {
    const path = Bun.which(tool);

    invariant(path !== null);
    symlinkSync(path, join(bin, tool));
  }

  ctx.port.setGuestPath(bin);

  const destination = join(ctx.directory, 'box', 'ws');

  // A path source is uploaded from the daemon, where a git source clones
  // inside the imp and needs no gzip there.
  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: destination,
    agent: 'plain',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await expect(spawn).rejects.toMatchObject({ code: 'transfer_failed' });

  await expect(spawn).rejects.toThrow(
    new RegExp(
      `^imp atc-\\w+ has no gzip, which unpacking the archive into ${destination} needs; install gzip in its image$`,
      'u',
    ),
  );
});

test('it refuses an imp spawn of a gateway with auth before touching impd', async () => {
  const ctx = await setupTest();
  const daemon = await startTestDaemon({ options: () => ctx.buildGatewayOptions() });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  await Promise.allSettled([spawn]);

  await expect(spawn).rejects.toMatchObject({ code: 'auth_target_unsupported' });

  expect(ctx.port.calls).toStrictEqual([]);
  expect(ctx.port.sessionRequests).toStrictEqual([]);
  expect(existsSync(ctx.marker)).toBeFalse();
});

test('it lists a gateway with auth as able to spawn, since a target with a broker binding can start it', async () => {
  const ctx = await setupTest();
  const daemon = await startTestDaemon({ options: () => ctx.buildGatewayOptions() });
  const answer = await daemon.client.sendRequest('agents.list');

  expect(answer['agents']).toStrictEqual([
    {
      id: 'claude',
      label: 'Claude',
      kind: 'claude',
      installed: true,
      brokerAuth: false,
      brokerRequired: false,
      spawnTargets: ['local', 'box'],
      capabilities: {
        spawn: true,
        headless: true,
        readTranscript: true,
        message: true,
        attach: true,
        screen: true,
        input: true,
      },
      models: null,
      spawnOptions: {
        model: {
          supported: true,
          values: null,
          examples: [
            { value: 'best', resolvesTo: null },
            { value: 'fable', resolvesTo: null },
            { value: 'opus', resolvesTo: null },
            { value: 'sonnet', resolvesTo: null },
            { value: 'haiku', resolvesTo: null },
            { value: 'opus[1m]', resolvesTo: null },
            { value: 'sonnet[1m]', resolvesTo: null },
            { value: 'opusplan', resolvesTo: null },
          ],
          default: null,
          backendEffect: 'applied',
          note: 'An alias or a full model name, passed as --model.',
          available: true,
        },
        effort: {
          supported: true,
          values: ['low', 'medium', 'high', 'xhigh', 'max'],
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: 'Passed as --effort. Which levels a session honours depends on its model.',
          available: true,
        },
        pluginDirs: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Each folder passed as --plugin-dir, after the folders the agent's config sets. An absolute path or one that starts with ~/ on the daemon's machine, without a .. segment; a path that does not exist or is not a folder, or a remote target, refuses the spawn.",
          available: true,
        },
        tools: {
          supported: true,
          values: null,
          examples: [
            { value: 'Read', resolvesTo: null },
            { value: 'Edit', resolvesTo: null },
            { value: 'Bash', resolvesTo: null },
          ],
          default: null,
          backendEffect: 'applied',
          note: "Claude's built-in tool names, the whole inventory, passed as --tools in a terminal and as the SDK's tools in a headless turn.",
          available: true,
        },
        skills: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Skill folders on the daemon's machine, each holding a SKILL.md. atc copies them into a plugin folder of the session's own, after the agent's own skills, and passes it as --plugin-dir.",
          available: true,
        },
        permissionMode: {
          supported: true,
          values: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Passed as --permission-mode, in place of any in the agent's args.",
          available: true,
        },
        outputSchema: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: expect.any(String),
          available: true,
        },
      },
    },
    {
      id: 'glm',
      label: 'glm',
      kind: 'gateway',
      installed: true,
      brokerAuth: true,
      brokerRequired: true,
      spawnTargets: ['box'],
      capabilities: {
        spawn: true,
        headless: true,
        readTranscript: true,
        message: true,
        attach: true,
        screen: true,
        input: true,
      },
      models: null,
      spawnOptions: {
        model: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "A tier alias the gateway's env maps, or a model name the provider accepts, passed as --model.",
          available: true,
        },
        effort: {
          supported: true,
          values: ['low', 'medium', 'high', 'xhigh', 'max'],
          examples: [],
          default: null,
          backendEffect: 'unverified',
          note: "Passed as --effort; the gateway's provider may ignore it.",
          available: true,
        },
        pluginDirs: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Each folder passed as --plugin-dir, after the folders the agent's config sets. An absolute path or one that starts with ~/ on the daemon's machine, without a .. segment; a path that does not exist or is not a folder, or a remote target, refuses the spawn.",
          available: false,
        },
        tools: {
          supported: true,
          values: null,
          examples: [
            { value: 'Read', resolvesTo: null },
            { value: 'Edit', resolvesTo: null },
            { value: 'Bash', resolvesTo: null },
          ],
          default: null,
          backendEffect: 'applied',
          note: "Claude's built-in tool names, the whole inventory, passed as --tools in a terminal and as the SDK's tools in a headless turn.",
          available: true,
        },
        skills: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Skill folders on the daemon's machine, each holding a SKILL.md. atc copies them into a plugin folder of the session's own, after the agent's own skills, and passes it as --plugin-dir.",
          available: true,
        },
        permissionMode: {
          supported: true,
          values: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Passed as --permission-mode, in place of any in the agent's args.",
          available: true,
        },
        outputSchema: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: expect.any(String),
          available: true,
        },
      },
    },
    {
      id: 'zai',
      label: 'zai',
      kind: 'gateway',
      installed: true,
      brokerAuth: false,
      brokerRequired: false,
      spawnTargets: ['local', 'box'],
      capabilities: {
        spawn: true,
        headless: true,
        readTranscript: true,
        message: true,
        attach: true,
        screen: true,
        input: true,
      },
      models: null,
      spawnOptions: {
        model: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "A tier alias the gateway's env maps, or a model name the provider accepts, passed as --model.",
          available: true,
        },
        effort: {
          supported: true,
          values: ['low', 'medium', 'high', 'xhigh', 'max'],
          examples: [],
          default: null,
          backendEffect: 'unverified',
          note: "Passed as --effort; the gateway's provider may ignore it.",
          available: true,
        },
        pluginDirs: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Each folder passed as --plugin-dir, after the folders the agent's config sets. An absolute path or one that starts with ~/ on the daemon's machine, without a .. segment; a path that does not exist or is not a folder, or a remote target, refuses the spawn.",
          available: true,
        },
        tools: {
          supported: true,
          values: null,
          examples: [
            { value: 'Read', resolvesTo: null },
            { value: 'Edit', resolvesTo: null },
            { value: 'Bash', resolvesTo: null },
          ],
          default: null,
          backendEffect: 'applied',
          note: "Claude's built-in tool names, the whole inventory, passed as --tools in a terminal and as the SDK's tools in a headless turn.",
          available: true,
        },
        skills: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Skill folders on the daemon's machine, each holding a SKILL.md. atc copies them into a plugin folder of the session's own, after the agent's own skills, and passes it as --plugin-dir.",
          available: true,
        },
        permissionMode: {
          supported: true,
          values: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: "Passed as --permission-mode, in place of any in the agent's args.",
          available: true,
        },
        outputSchema: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
          note: expect.any(String),
          available: true,
        },
      },
    },
  ]);
});

test('it provisions the host of a spawn before readying it and starts the harness only behind a ready broker', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const binding = await store.readAuthBinding(toSessionID(id));

  const calls = ctx.port.calls.filter((call) => !call.startsWith('leases.renew'));

  const grants = await ctx.port.readGrants(imp);

  expect(calls).toStrictEqual([
    'system.info',
    'tokens.whoami',
    'secrets.list',
    `imps.get ${imp}`,
    `imps.create ${imp}`,
    `grants.list ${imp}`,
    `grants.add ${imp} glm`,
    'system.info',
    `imps.get ${imp}`,
    expect.toStartWith(`leases.acquire ${imp} `),
    expect.toInclude('mkdir -p "$1/run" && { [ -z "$2" ] || [ -x "$2" ]; }'),
    expect.toStartWith(`files.write ${imp} atc/records/`),
    expect.toInclude(`/records ${id}.json .${id}.json.`),
    expect.toInclude(`/records ${id}.scope.json .${id}.scope.json.`),
    expect.toStartWith(`reverse ${imp} `),
    expect.toStartWith(`exec.start ${imp} `),
  ]);

  expect(
    ctx.port.sessionRequests.map((request) => [
      request.kind,
      request.kind === 'start' ? request.require : undefined,
    ]),
  ).toStrictEqual([['start', ['broker']]]);

  expect(grants).toStrictEqual(['glm']);
  expect(binding).toMatchObject({ state: 'ready', revision: 1, hostName: imp });
});

test('it lists an agent that takes the broker credential as spawnable on a daemon with a broker target', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [
        glm,
        buildMockAgentAdapter({ id: 'plain' }),
        buildStubBrokeredAgentAdapter({
          id: 'subscription',
          brokerRequired: false,
          isSelected: () => true,
        }),
      ],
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

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['agents']).toStrictEqual([
    {
      id: 'glm',
      label: 'GLM',
      kind: 'claude',
      installed: true,
      brokerAuth: true,
      brokerRequired: true,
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
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        effort: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        pluginDirs: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        tools: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        skills: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        permissionMode: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        outputSchema: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
      },
    },
    {
      id: 'plain',
      label: 'plain',
      kind: 'plain',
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
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        effort: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        pluginDirs: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        tools: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        skills: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        permissionMode: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        outputSchema: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
      },
    },
    {
      id: 'subscription',
      label: 'GLM',
      kind: 'claude',
      installed: true,
      brokerAuth: true,
      brokerRequired: false,
      spawnTargets: ['local', 'box'],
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
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        effort: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        pluginDirs: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        tools: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        skills: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        permissionMode: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
        outputSchema: {
          supported: false,
          available: false,
          values: null,
          examples: [],
          default: null,
          backendEffect: null,
          note: null,
        },
      },
    },
  ]);
});

test('it starts a brokered harness with the variables its guest plan holds beside the ones atc sets', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const [start] = ctx.port.sessionRequests;

  invariant(start?.kind === 'start', 'expected the harness start');

  expect(start.env).toMatchObject({
    ANTHROPIC_AUTH_TOKEN: 'broker-placeholder',
    CLAUDE_CONFIG_DIR: expect.toEndWith(`/sessions/${id}/claude-config`),
    ATC_SESSION_ID: id,
  });
});

test('it gives the guest plan of a brokered harness the host of the profile that turns telemetry on', async () => {
  const ctx = await setupTest();

  const glm = buildMockAgentAdapter({
    id: 'glm',
    planGuestSpawn: (_opts, guest) => ({
      bin: 'sleep',
      args: ['30'],
      files: {},
      env: { RECORDS_HOST: guest.auth?.telemetryHost ?? 'none' },
    }),
    findAuthSelection: () => ({
      brokerRequired: true,
      gateway: {
        id: 'glm',
        baseURL: 'https://api.z.ai/api/anthropic',
        auth: { profiles: ['glm', 'records'], placeholderEnv: {} },
      },
      profiles: new Map([
        [
          'glm',
          buildMockAuthProfile({
            name: 'glm',
            secret: 'glm',
            host: 'api.z.ai',
            header: 'authorization',
            scheme: 'bearer',
          }),
        ],
        [
          'records',
          buildMockAuthProfile({
            name: 'records',
            secret: 'records',
            host: 'records.example.com',
            header: 'authorization',
            scheme: 'bearer',
            telemetry: { logs: true },
          }),
        ],
      ]),
    }),
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm],
      targets: [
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
    grantable: ['glm', 'records'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('records', 'custom', [
    { host: 'records.example.com', header: 'authorization', scheme: 'bearer' },
  ]);

  await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  const [start] = ctx.port.sessionRequests;

  invariant(start?.kind === 'start', 'expected the harness start');

  expect(start.env).toMatchObject({ RECORDS_HOST: 'records.example.com' });
});

test('it refuses a brokered spawn whose guest plan sets a proxy variable before touching impd', async () => {
  const ctx = await setupTest();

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

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const proxied = buildStubProxiedAgentAdapter({ id: 'proxied' });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm, proxied],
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

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'proxied',
    target: 'box',
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: { problem: 'guest_env_conflict', variable: 'https_proxy' },
  });

  expect(ctx.port.calls).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a spawn on an impd older than 2.2.0 after reads alone', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  ctx.port.version = '2.1.0';

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  await spawn.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  const calls: readonly unknown[] = ctx.port.calls;

  await expect(spawn).rejects.toMatchObject({
    code: 'host_unavailable',
    message:
      'the imp broker refused a runtime auth call: impd 2.1.0 is older than 2.2.0, the oldest impd this atc supports; upgrade impd to 2.2.0 or later',
    data: { provider: 'imp', problem: 'impd_outdated' },
  });

  expect(calls).toStrictEqual([
    'system.info',
    'tokens.whoami',
    'secrets.list',
    expect.toStartWith('imps.get atc-'),
  ]);

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a spawn whose broker is not ready, takes back its imp, and lists no session', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  ctx.port.startBrokerFailure();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  await spawn.catch(() => null);

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const bindings = await store.readAuthBindings();
  const listed = await daemon.client.sendRequest('session.list');

  const lifecycle = ctx.port.calls.filter(
    (call) => call.startsWith('imps.create ') || call.startsWith('imps.destroy '),
  );

  const [created] = lifecycle;

  invariant(created !== undefined, 'the spawn created no imp');

  const imp = created.slice('imps.create '.length);

  await expect(spawn).rejects.toMatchObject({
    code: 'broker_not_ready',
    data: { detail: 'the broker CA did not install' },
  });

  expect(lifecycle).toStrictEqual([`imps.create ${imp}`, `imps.destroy ${imp}`]);
  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(bindings).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it binds an agent that takes the broker credential only where a broker is on an imp target and starts it behind the broker', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [
        glm,
        buildStubBrokeredAgentAdapter({
          id: 'subscription',
          brokerRequired: false,
          isSelected: () => true,
        }),
      ],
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

  await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'subscription',
    target: 'box',
  });

  const imp = getOnlyImpName(ctx.port);

  const grants = await ctx.port.readGrants(imp);

  expect(
    ctx.port.sessionRequests.map((request) => [
      request.kind,
      request.kind === 'start' ? request.require : undefined,
    ]),
  ).toStrictEqual([['start', ['broker']]]);

  expect(grants).toStrictEqual(['glm']);
});

test('it refuses to revive a session whose agent dropped the broker credential while its host holds a binding', async () => {
  const ctx = await setupTest();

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

  let authSelected = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => authSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.auth.revoke', { session: id });

  authSelected = false;
  ctx.port.calls.length = 0;

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await adopt.catch(() => null);

  await expect(adopt).rejects.toMatchObject({
    code: 'auth_rebind_required',
    data: { agent: 'glm', state: 'revoked' },
  });

  expect(ctx.port.calls).toStrictEqual([]);
});

test('it revives a session whose agent takes no broker credential on a host that holds no binding', async () => {
  const ctx = await setupTest();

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

  let authSelected = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => authSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  authSelected = false;

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  expect(
    ctx.port.sessionRequests.map((request) => [
      request.kind,
      request.kind === 'start' ? request.require : undefined,
    ]),
  ).toStrictEqual([
    ['start', undefined],
    ['start', undefined],
  ]);
});

test('it restores a session whose agent dropped the broker credential while its host holds a binding without a terminal', async () => {
  const ctx = await setupTest();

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

  let authSelected = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => authSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.auth.revoke', { session: id });

  authSelected = false;

  await daemon.restart();

  const before = ctx.port.sessionRequests.length;

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  expect(ctx.port.sessionRequests.length - before).toBe(0);

  expect(getRecord(got, 'session')).toMatchObject({
    mode: 'headless',
    lastMsg: `agent 'glm' takes no credential from the target's broker, but its host holds a runtime auth binding; give the agent its auth block back, or forget the session. Once the auth block is back: atc session adopt ${id} (MCP: atc_session_adopt)`,
    restoreRefusal: 'auth_rebind_required',
  });
});

test('it restores a session whose agent takes no broker credential on a host that holds no binding', async () => {
  const ctx = await setupTest();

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

  let authSelected = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => authSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  authSelected = false;

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.restart();

  const before = ctx.port.sessionRequests.length;

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  expect(ctx.port.sessionRequests.length - before).toBe(1);
  expect(getRecord(got, 'session')).toMatchObject({ mode: 'pty' });
});

test('it refuses a revive that a revoke blocks while its host wakes, sending no start', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  ctx.port.startLeaseHold();

  // A held lease acquisition would keep the daemon's stop waiting.
  const stopLeaseHold = registerTestCleanup(() => {
    ctx.port.stopLeaseHold();
  });

  ctx.port.calls.length = 0;

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(ctx.port.calls).toContainEqual(expect.toStartWith(`leases.acquire ${imp} `));
  });

  ctx.port.setGrantRemovalFailure('UNREACHABLE');

  const revoke = daemon.client.sendRequest('session.auth.revoke', { session: id });

  await revoke.catch(() => null);

  stopLeaseHold();

  await adopt.catch(() => null);

  await waitFor(() => {
    expect(ctx.port.findState(imp)).toBe('sleeping');
  });

  const grants = await ctx.port.readGrants(imp);

  await expect(revoke).rejects.toMatchObject({ code: 'auth_revocation_pending' });

  await expect(adopt).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { state: 'revocation_pending' },
  });

  expect(ctx.port.sessionRequests.length).toBe(1);
  expect(grants).toStrictEqual(['glm']);
});

test('it refuses a sub-session spawn that a revoke blocks while it readies the shared host, sending no start', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  ctx.port.startLeaseHold();

  // A held lease acquisition would keep the daemon's stop waiting.
  const stopLeaseHold = registerTestCleanup(() => {
    ctx.port.stopLeaseHold();
  });

  ctx.port.calls.length = 0;

  const child = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(ctx.port.calls).toContainEqual(expect.toStartWith(`leases.acquire ${imp} `));
  });

  ctx.port.setGrantRemovalFailure('UNREACHABLE');

  const revoke = daemon.client.sendRequest('session.auth.revoke', { session: parentID });

  await revoke.catch(() => null);

  stopLeaseHold();

  await child.catch(() => null);

  await expect(revoke).rejects.toMatchObject({ code: 'auth_revocation_pending' });

  await expect(child).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { state: 'revocation_pending' },
  });

  expect(ctx.port.sessionRequests).toHaveLength(1);
});

test('it puts a shared host back to sleep when a revoke refuses the sub-session that woke it, keeping the imp and its grant', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  await daemon.client.sendRequest('session.kill', { session: parentID });

  await waitFor(() => {
    expect(ctx.port.findState(imp)).toBe('sleeping');
  });

  ctx.port.startLeaseHold();

  // A held lease acquisition would keep the daemon's stop waiting.
  const stopLeaseHold = registerTestCleanup(() => {
    ctx.port.stopLeaseHold();
  });

  ctx.port.calls.length = 0;

  const child = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(ctx.port.calls).toContainEqual(expect.toStartWith(`leases.acquire ${imp} `));
  });

  ctx.port.setGrantRemovalFailure('UNREACHABLE');

  const revoke = daemon.client.sendRequest('session.auth.revoke', { session: parentID });

  await revoke.catch(() => null);

  stopLeaseHold();

  await child.catch(() => null);

  await waitFor(() => {
    expect(ctx.port.findState(imp)).toBe('sleeping');
  });

  const grants = await ctx.port.readGrants(imp);

  await expect(revoke).rejects.toMatchObject({ code: 'auth_revocation_pending' });
  await expect(child).rejects.toMatchObject({ code: 'auth_blocked' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.destroy'))).toStrictEqual([]);
  expect(grants).toStrictEqual(['glm']);
});

test('it keeps a shared host awake when a revoke refuses a sub-session while another harness runs there', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  ctx.port.startLeaseHold();

  // A held lease acquisition would keep the daemon's stop waiting.
  const stopLeaseHold = registerTestCleanup(() => {
    ctx.port.stopLeaseHold();
  });

  ctx.port.calls.length = 0;

  const child = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(ctx.port.calls).toContainEqual(expect.toStartWith(`leases.acquire ${imp} `));
  });

  ctx.port.setGrantRemovalFailure('UNREACHABLE');

  const revoke = daemon.client.sendRequest('session.auth.revoke', { session: parentID });

  await revoke.catch(() => null);

  stopLeaseHold();

  await child.catch(() => null);

  await expect(revoke).rejects.toMatchObject({ code: 'auth_revocation_pending' });
  await expect(child).rejects.toMatchObject({ code: 'auth_blocked' });

  expect(ctx.port.findState(imp)).toBe('running');
  expect(ctx.port.calls.filter((call) => call.startsWith('imps.sleep'))).toStrictEqual([]);
});

test('it keeps a host awake for a sub-session that readies it while a refused revive puts it to sleep', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  await daemon.client.sendRequest('session.kill', { session: parentID });

  ctx.port.startBrokerFailure();
  ctx.port.startReleaseHold();

  // A held lease release would keep the daemon's stop waiting.
  const stopReleaseHold = registerTestCleanup(() => {
    ctx.port.stopReleaseHold();
  });

  ctx.port.calls.length = 0;

  const revive = daemon.client.sendRequest('session.adopt', {
    session: parentID,
    cols: 80,
    rows: 24,
  });

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.startsWith('leases.release'))).toHaveLength(1);
  });

  ctx.port.stopBrokerFailure();

  const child = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.startsWith(`grants.list ${imp}`))).toHaveLength(2);
  });

  stopReleaseHold();

  await revive.catch(() => null);

  const spawnedChild = await child;

  const childID = String(getRecord(spawnedChild, 'session')['id']);

  const got = await daemon.client.sendRequest('session.get', { session: childID });

  await expect(revive).rejects.toMatchObject({ code: 'broker_not_ready' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.sleep'))).toStrictEqual([]);
  expect(ctx.port.findState(imp)).toBe('running');
  expect(getRecord(got, 'session')).toMatchObject({ mode: 'pty', alive: true });
});

test('it puts a host to sleep after a refused revive when no other launch readies it', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  await daemon.client.sendRequest('session.kill', { session: parentID });

  ctx.port.startBrokerFailure();
  ctx.port.startReleaseHold();

  const stopReleaseHold = registerTestCleanup(() => {
    ctx.port.stopReleaseHold();
  });

  ctx.port.calls.length = 0;

  const revive = daemon.client.sendRequest('session.adopt', {
    session: parentID,
    cols: 80,
    rows: 24,
  });

  await waitFor(() => {
    expect(ctx.port.calls.filter((call) => call.startsWith('leases.release'))).toHaveLength(1);
  });

  stopReleaseHold();

  await revive.catch(() => null);

  await waitFor(() => {
    expect(ctx.port.findState(imp)).toBe('sleeping');
  });

  await expect(revive).rejects.toMatchObject({ code: 'broker_not_ready' });

  expect(ctx.port.calls.filter((call) => call.startsWith('imps.sleep'))).toHaveLength(1);
});

test('it spawns a sub-session on the shared host while it readies when no revoke comes between', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  const parentID = String(getRecord(parent, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  ctx.port.startLeaseHold();

  // A held lease acquisition would keep the daemon's stop waiting.
  const stopLeaseHold = registerTestCleanup(() => {
    ctx.port.stopLeaseHold();
  });

  ctx.port.calls.length = 0;

  const child = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    parent: parentID,
  });

  await waitFor(() => {
    expect(ctx.port.calls).toContainEqual(expect.toStartWith(`leases.acquire ${imp} `));
  });

  stopLeaseHold();

  await child;

  expect(ctx.port.sessionRequests).toHaveLength(2);
});

test('it sends no start for a revive that a revoke blocks while its connection to impd opens', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  ctx.port.startUpgradeHold();

  // A held connection upgrade would keep the daemon's stop waiting.
  const stopUpgradeHold = registerTestCleanup(() => {
    ctx.port.stopUpgradeHold();
  });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(ctx.port.countHeldUpgrades()).toBe(1);
  });

  ctx.port.setGrantRemovalFailure('UNREACHABLE');

  const revoke = daemon.client.sendRequest('session.auth.revoke', { session: id });

  await revoke.catch(() => null);

  stopUpgradeHold();

  await adopt.catch(() => null);

  const grants = await ctx.port.readGrants(imp);

  await expect(revoke).rejects.toMatchObject({ code: 'auth_revocation_pending' });

  await expect(adopt).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { state: 'revocation_pending' },
  });

  expect(ctx.port.sessionRequests.length).toBe(1);
  expect(grants).toStrictEqual(['glm']);
});

test('it sends the start of a revive whose connection to impd opens late when no revoke comes between', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  await daemon.client.sendRequest('session.kill', { session: id });

  ctx.port.startUpgradeHold();

  // A held connection upgrade would keep the daemon's stop waiting.
  const stopUpgradeHold = registerTestCleanup(() => {
    ctx.port.stopUpgradeHold();
  });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(ctx.port.countHeldUpgrades()).toBe(1);
  });

  stopUpgradeHold();

  await adopt;

  expect(ctx.port.sessionRequests).toHaveLength(2);
});

test('it revives a session while its host wakes when no revoke comes between', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  ctx.port.startLeaseHold();

  // A held lease acquisition would keep the daemon's stop waiting.
  const stopLeaseHold = registerTestCleanup(() => {
    ctx.port.stopLeaseHold();
  });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(ctx.port.calls).toContainEqual(expect.toStartWith(`leases.acquire ${imp} `));
  });

  stopLeaseHold();

  await adopt;

  expect(ctx.port.sessionRequests).toHaveLength(2);
});

test('it revives a slept session after verifying its binding, granting nothing again', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  ctx.port.calls.length = 0;

  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  expect(ctx.port.calls.filter((call) => !call.startsWith('leases.renew'))).toStrictEqual([
    'system.info',
    'tokens.whoami',
    'secrets.list',
    `imps.get ${imp}`,
    `grants.list ${imp}`,
    'system.info',
    `imps.get ${imp}`,
    expect.toStartWith(`leases.acquire ${imp} `),
    expect.toInclude('mkdir -p "$1/run" && { [ -z "$2" ] || [ -x "$2" ]; }'),
    expect.toStartWith(`files.write ${imp} atc/records/`),
    expect.toInclude(`/records ${id}.json .${id}.json.`),
    expect.toInclude(`/records ${id}.scope.json .${id}.scope.json.`),
    expect.toStartWith(`reverse ${imp} `),
    expect.toStartWith(`exec.start ${imp} `),
  ]);

  expect(
    ctx.port.sessionRequests.map((request) => [
      request.kind,
      request.kind === 'start' ? request.require : undefined,
    ]),
  ).toStrictEqual([
    ['start', ['broker']],
    ['start', ['broker']],
  ]);
});

test('it refuses to revive a session whose grant was revoked outside atc and grants it no more', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
  await ctx.port.removeGrant(imp, 'glm');

  ctx.port.calls.length = 0;

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await adopt.catch(() => null);

  await expect(adopt).rejects.toMatchObject({ code: 'auth_grant_missing' });

  expect(ctx.port.sessionRequests.length).toBe(1);
  expect(ctx.port.calls.filter((call) => call.startsWith('grants.add'))).toStrictEqual([]);
  expect(ctx.port.findState(imp)).toBe('sleeping');
});

test('it refuses to revive a session whose broker is not ready and puts its host back to sleep', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  ctx.port.startBrokerFailure();

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await adopt.catch(() => null);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(adopt).rejects.toMatchObject({ code: 'broker_not_ready' });

  expect(ctx.port.findState(imp)).toBe('sleeping');

  expect(listed).toMatchObject({
    sessions: [
      {
        id,
        alive: false,
        lastMsg: 'imp broker not ready (the broker CA did not install)',
        lifecycle: { vm: 'asleep' },
      },
    ],
  });
});

test('it provisions concurrent spawns each in an imp of its own with only its own grant', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const spawned = await Promise.all([
    daemon.client.sendRequest('session.spawn', { cwd: ctx.directory, agent: 'glm', target: 'box' }),
    daemon.client.sendRequest('session.spawn', { cwd: ctx.directory, agent: 'glm', target: 'box' }),
  ]);

  const imps = ctx.port.collectImpNames();

  const grants = await Promise.all(imps.map((imp) => ctx.port.readGrants(imp)));
  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const bindings = await store.readAuthBindings();

  expect<readonly unknown[]>(imps).toStrictEqual([
    expect.stringMatching(/^atc-[\da-z]{10}$/u),
    expect.stringMatching(/^atc-[\da-z]{10}$/u),
  ]);

  expect(grants).toStrictEqual([['glm'], ['glm']]);

  expect(bindings.map((binding) => binding.hostKey)).toIncludeSameMembers(
    spawned.map((answer) => getRecord(answer, 'session')['id']),
  );

  expect(bindings.map((binding) => binding.hostName)).toIncludeSameMembers(imps);
  expect(bindings.map((binding) => binding.state)).toStrictEqual(['ready', 'ready']);
});

test('it revokes the grants of a running session while its harness keeps running', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const revoked = await daemon.client.sendRequest('session.auth.revoke', { session: id });
  const listed = await daemon.client.sendRequest('session.list');
  const grants = await ctx.port.readGrants(imp);

  expect(revoked).toStrictEqual({ revoked: true });
  expect(grants).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [expect.objectContaining({ id, alive: true })] });
});

test('it refuses to revive a session revoked while it slept', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.auth.revoke', { session: id });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await adopt.catch(() => null);

  await expect(adopt).rejects.toMatchObject({ code: 'auth_blocked', data: { state: 'revoked' } });

  expect(ctx.port.sessionRequests).toHaveLength(1);
});

test('it rebinds a revoked session so it revives under the next revision', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.auth.revoke', { session: id });

  const rebound = await daemon.client.sendRequest('session.auth.rebind', { session: id });

  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  expect(rebound).toStrictEqual({ revision: 2, restartPending: [id] });

  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([
    expect.objectContaining({
      kind: 'start',
      argv: ['sh', '-c', 'echo "revision 1"; exec sleep 30'],
    }),
    expect.objectContaining({
      kind: 'start',
      argv: ['sh', '-c', 'echo "revision 2"; exec sleep 30'],
    }),
    expect.objectContaining({
      kind: 'start',
      argv: ['sh', '-c', 'echo "revision 2"; exec sleep 30'],
    }),
  ]);
});

test('it restarts a suspended harness under the new revision when a rebind comes before its adopt', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  await daemon.client.sendRequest('session.kill', { session: id });

  judgeSelected = true;

  const rebound = await daemon.client.sendRequest('session.auth.rebind', { session: id });
  const pending = await daemon.client.sendRequest('session.get', { session: id });

  const [started] = ctx.port.sessionRequests;

  invariant(started !== undefined);

  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  const adopted = await daemon.client.sendRequest('session.get', { session: id });

  expect(rebound).toStrictEqual({ revision: 2, restartPending: [id] });

  expect(getRecord(pending, 'session')).toMatchObject({
    alive: false,
    lastMsg: 'auth revision 2 applies at the next launch',
  });

  expect(ctx.port.getProcessArgv(started.name, started.session)).toStrictEqual([
    'sh',
    '-c',
    'echo "revision 2"; exec sleep 30',
  ]);

  expect(getRecord(adopted, 'session')).toMatchObject({ alive: true, lastMsg: 'revived' });

  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([
    expect.objectContaining({
      kind: 'start',
      argv: ['sh', '-c', 'echo "revision 1"; exec sleep 30'],
    }),
    expect.objectContaining({
      kind: 'start',
      argv: ['sh', '-c', 'echo "revision 2"; exec sleep 30'],
    }),
    expect.objectContaining({
      kind: 'start',
      argv: ['sh', '-c', 'echo "revision 2"; exec sleep 30'],
    }),
  ]);
});

test('it refuses an adopt whose outdated harness ignores its kill, leaves the session exited and blocks a second adopt', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;
  let ignoresHangup = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
    ignoresHangup: () => ignoresHangup,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

      failedSpawnExitWaitMs: 100,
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
  const [started] = ctx.port.sessionRequests;

  invariant(started !== undefined);

  // The harness prints its revision only after it ignores the hangup, so a
  // kill sent before that output would end it.
  await waitFor(() => {
    expect(ctx.port.getEnd(started.name, started.session)).toBeGreaterThan(0);
  });

  await daemon.client.sendRequest('session.kill', { session: id });

  judgeSelected = true;
  ignoresHangup = false;

  await daemon.client.sendRequest('session.auth.rebind', { session: id });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await expect(adopt).rejects.toMatchObject({ code: 'session_dead' });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  const again = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await expect(again).rejects.toMatchObject({ code: 'no_such_session' });

  expect(getRecord(got, 'session')).toMatchObject({ alive: false, lastMsg: 'killed' });

  expect(ctx.port.getProcessArgv(started.name, started.session)).toStrictEqual([
    'sh',
    '-c',
    `trap '' HUP; echo "revision 1"; exec sleep 30`,
  ]);

  expect(ctx.port.sessionRequests).toHaveLength(2);
});

test('it records an adopt whose outdated harness ignores its kill as stopped, so a restore after a daemon restart starts nothing', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;
  let ignoresHangup = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
    ignoresHangup: () => ignoresHangup,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

      failedSpawnExitWaitMs: 100,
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
  const [started] = ctx.port.sessionRequests;

  invariant(started !== undefined);

  // The harness prints its revision only after it ignores the hangup, so a
  // kill sent before that output would end it.
  await waitFor(() => {
    expect(ctx.port.getEnd(started.name, started.session)).toBeGreaterThan(0);
  });

  await daemon.client.sendRequest('session.kill', { session: id });

  judgeSelected = true;
  ignoresHangup = false;

  await daemon.client.sendRequest('session.auth.rebind', { session: id });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await expect(adopt).rejects.toMatchObject({ code: 'session_dead' });

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  expect(getRecord(got, 'session')).toMatchObject({
    alive: false,
    lifecycle: { desired: 'stop' },
  });

  expect(ctx.port.sessionRequests).toHaveLength(2);
});

test('it leaves a session stopped and starts no fresh harness when a stop lands while an adopt waits on its outdated harness', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
    ignoresHangup: () => !judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

      // The wait is long enough for the stop and the test's own kill to land inside it.
      failedSpawnExitWaitMs: 10_000,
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
  const [started] = ctx.port.sessionRequests;

  invariant(started !== undefined);

  // The harness prints its revision only after it ignores the hangup, so a
  // kill sent before that output would end it.
  await waitFor(() => {
    expect(ctx.port.getEnd(started.name, started.session)).toBeGreaterThan(0);
  });

  await daemon.client.sendRequest('session.kill', { session: id });

  judgeSelected = true;

  await daemon.client.sendRequest('session.auth.rebind', { session: id });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await waitFor(async () => {
    expect(ctx.port.sessionRequests).toHaveLength(2);

    const waiting = await daemon.client.sendRequest('session.get', { session: id });

    expect(getRecord(waiting, 'session')).toMatchObject({ alive: false, lastMsg: 'revived' });
  });

  const stop = daemon.client.sendRequest('session.kill', { session: id, stopOnly: true });

  // The harness ignores the hangup, so the kill wait lasts until the test
  // ends it once the stop has landed.
  await waitFor(async () => {
    const stopping = await daemon.client.sendRequest('session.get', { session: id });

    expect(getRecord(stopping, 'session')).toMatchObject({ alive: false, lastMsg: 'stopping' });
  });

  ctx.port.killProcess(started.name, started.session);

  const stopped = await stop;

  await expect(adopt).rejects.toMatchObject({ code: 'no_such_session' });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  expect(stopped).toStrictEqual({ stopped: true });
  expect(getRecord(got, 'session')).toMatchObject({ alive: false, lastMsg: 'killed' });
  expect(ctx.port.sessionRequests).toHaveLength(2);
});

test('it lists a running harness as pending a restart after a rebind and leaves it running', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const rebound = await daemon.client.sendRequest('session.auth.rebind', { session: id });
  const got = await daemon.client.sendRequest('session.get', { session: id });

  const [started] = ctx.port.sessionRequests;

  invariant(started !== undefined);

  expect(rebound).toStrictEqual({ revision: 2, restartPending: [id] });

  expect(getRecord(got, 'session')).toMatchObject({
    alive: true,
    lastMsg: 'auth revision 2 applies at the next launch',
  });

  expect(ctx.port.getProcessArgv(started.name, started.session)).toStrictEqual([
    'sh',
    '-c',
    'echo "revision 1"; exec sleep 30',
  ]);
});

test('it forgets a bound session by destroying its imp and dropping its binding, never a secret', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

      forgetConfirmMs: 60_000,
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
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  await daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const bindings = await store.readAuthBindings();
  const secrets = await ctx.port.readSecrets();

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
  expect(secrets.map((secret) => secret.name)).toStrictEqual(['glm']);
  expect(bindings).toStrictEqual([]);
});

test("it runs a sub-session under the same binding in its parent's imp without granting again", async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  ctx.port.calls.length = 0;

  await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
  });

  expect<readonly unknown[]>(ctx.port.collectImpNames()).toStrictEqual([expect.any(String)]);

  expect(
    ctx.port.calls.filter(
      (call) => call.startsWith('imps.create') || call.startsWith('grants.add'),
    ),
  ).toStrictEqual([]);

  expect(
    ctx.port.sessionRequests.map((request) => [
      request.kind,
      request.kind === 'start' ? request.require : undefined,
    ]),
  ).toStrictEqual([
    ['start', ['broker']],
    ['start', ['broker']],
  ]);
});

test("it refuses a sub-session without runtime auth in a bound parent's imp", async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm, buildMockAgentAdapter({ id: 'plain' })],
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'plain',
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
  });

  await spawn.catch(() => null);

  await expect(spawn).rejects.toMatchObject({ code: 'auth_binding_mismatch' });

  expect(ctx.port.sessionRequests).toHaveLength(1);
});

test('it takes back, as it starts, a spawn a stopped daemon left provisioning', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await createRuntimeAuthBinder(store, []).createBinding(ctx.provider.credentials.broker, {
    hostKey: toSessionID('orphan'),
    target: 'box',
    targetIdentity: 'imp:test',
    binding: {
      agent: 'glm',
      baseURL: 'https://api.z.ai/api/anthropic',
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      placeholderEnv: {},
      profileEnv: {},
      telemetryHost: null,
      takesHostRepo: null,
      hash: 'h1',
    },
  });

  ctx.port.calls.length = 0;

  await daemon.restart();

  await waitFor(() => {
    expect(ctx.port.collectImpNames()).toStrictEqual([]);
  });

  expect(ctx.port.calls).toStrictEqual([
    'tokens.whoami',
    'imps.get atc-orphan',
    'imps.destroy atc-orphan',
    'imps.get atc-orphan',
  ]);
});

test('it restores a session whose broker is not ready without a terminal', async () => {
  const ctx = await setupTest();

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.restart();

  ctx.port.startBrokerFailure();

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id, alive: false, mode: 'headless' })],
  });
});

test('it restores every session on a host whose agent added a profile on a target that rebinds a changed selection, granting it at the next revision', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
      ],
      defaultTarget: 'box',
      restoreBootTimeoutMs: 10,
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a2',
    parent: parentID,
  });

  const childID = String(getRecord(child, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  // The stub agent never reports it booted, so the restore starts the sub-session once the boot cap runs out.
  await waitFor(async () => {
    const got = await daemon.client.sendRequest('session.get', { session: childID });

    expect(getRecord(got, 'session')['mode']).toBe('pty');
  });

  const listed = await daemon.client.sendRequest('session.list');
  const grants = await ctx.port.readGrants(imp);
  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const binding = await store.readAuthBinding(toSessionID(parentID));

  expect(listed).toStrictEqual({
    sessions: expect.toIncludeSameMembers([
      expect.objectContaining({ id: parentID, mode: 'pty', alive: true }),
      expect.objectContaining({ id: childID, mode: 'pty', alive: true }),
    ]),
  });

  expect(grants).toIncludeSameMembers(['glm', 'judge']);
  expect(binding).toMatchObject({ state: 'ready', revision: 2 });
});

test('it revokes the grant of a dropped profile as it restores a session on a target that rebinds a changed selection', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let judgeSelected = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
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
  const imp = getOnlyImpName(ctx.port);

  judgeSelected = false;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: id });
  const grants = await ctx.port.readGrants(imp);

  expect(getRecord(got, 'session')).toMatchObject({ mode: 'pty', alive: true });
  expect(grants).toStrictEqual(['glm']);
});

test('it refuses to restore a session whose agent added a profile on a target that leaves a changed selection to a rebind', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
  const imp = getOnlyImpName(ctx.port);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: id });
  const grants = await ctx.port.readGrants(imp);

  const adopted = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  expect(getRecord(got, 'session')['mode']).toBe('headless');
  expect(grants).toStrictEqual(['glm']);

  await expect(adopted).rejects.toMatchObject({ code: 'auth_rebind_required' });
});

test('it lists a restore refused for a changed auth selection with the rebind hint and reports it in the restart check', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
    name: 'cloud-review',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  judgeSelected = true;

  await daemon.restart();

  const verdict = await verifyRestoredFleet(daemon.client, {
    timeoutSeconds: 60,
    snapshot: [{ id, name: 'cloud-review', exited: false }],
    clock: systemClock,
    restoreBootTimeoutMs: 15_000,
  });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  const refusal = `the auth profiles host ${id} uses changed since it was bound; rebind it to adopt them. Fix: atc session rebind ${id} (MCP: atc_session_auth_rebind), then atc session adopt ${id} (MCP: atc_session_adopt)`;

  expect(getRecord(got, 'session')).toMatchObject({
    mode: 'headless',
    lastMsg: refusal,
    restoreRefusal: 'auth_rebind_required',
  });

  expect(verdict).toStrictEqual({
    total: 1,
    failed: [
      {
        name: 'cloud-review',
        id,
        reason: `restore refused (auth_rebind_required): ${refusal}`,
      },
    ],
  });
});

test('it reports a restore refused for a dropped auth block in the restart check', async () => {
  const ctx = await setupTest();

  let authSelected = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: false,
    isSelected: () => authSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
    name: 'gateway-docs',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  authSelected = false;

  await daemon.restart();

  const verdict = await verifyRestoredFleet(daemon.client, {
    timeoutSeconds: 60,
    snapshot: [{ id, name: 'gateway-docs', exited: false }],
    clock: systemClock,
    restoreBootTimeoutMs: 15_000,
  });

  expect(verdict).toStrictEqual({
    total: 1,
    failed: [
      {
        name: 'gateway-docs',
        id,
        reason: `restore refused (auth_rebind_required): agent 'glm' takes no credential from the target's broker, but its host holds a runtime auth binding; give the agent its auth block back, or forget the session. Once the auth block is back: atc session adopt ${id} (MCP: atc_session_adopt)`,
      },
    ],
  });
});

test('it refuses to restore a session whose agent dropped the broker credential on a target that rebinds a changed selection', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let authSelected = true;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: false,
    isSelected: () => authSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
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

  authSelected = false;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: id });
  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const binding = await store.readAuthBinding(toSessionID(id));

  const adopted = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  expect(getRecord(got, 'session')['mode']).toBe('headless');
  expect(binding).toMatchObject({ state: 'ready', revision: 1 });

  await expect(adopted).rejects.toMatchObject({ code: 'auth_rebind_required' });
});

test('it refuses to restore a session whose agent added a profile on a target that rebinds a changed selection while another agent shares its host', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const kimi = buildStubBrokeredAgentAdapter({
    id: 'kimi',
    brokerRequired: true,
    isSelected: () => true,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm, kimi],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: createLocalPTYProvider(),
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);

  await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'kimi',
    target: 'box',
    resume: 'a2',
    parent: parentID,
  });

  const imp = getOnlyImpName(ctx.port);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const adopted = daemon.client.sendRequest('session.adopt', {
    session: parentID,
    cols: 80,
    rows: 24,
  });

  await expect(adopted).rejects.toMatchObject({ code: 'auth_rebind_required' });

  const grants = await ctx.port.readGrants(imp);

  expect(grants).toStrictEqual(['glm']);
});

test('it shows a running harness on the host that its auth revision applies at the next launch once a revive rebinds a changed selection', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a2',
    parent: parentID,
  });

  const childID = String(getRecord(child, 'session')['id']);

  const childStart = ctx.port.sessionRequests.find(
    (request) => request.kind === 'start' && request.env['ATC_SESSION_ID'] === childID,
  );

  invariant(childStart?.kind === 'start', 'the sub-session sent no start request');

  const childSocket = childStart.env['ATC_SOCKET'];

  invariant(childSocket !== undefined, 'the sub-session started without a hook socket');

  await daemon.client.sendRequest('session.kill', { session: childID });

  // A kill answers before the harness's process ends, and a revive before
  // that end would attach to the dying process. The hook socket goes once
  // the end has run.
  await waitFor(() => {
    expect(existsSync(childSocket)).toBeFalse();
  });

  judgeSelected = true;

  await daemon.client.sendRequest('session.adopt', { session: childID, cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: parentID });

  expect(getRecord(got, 'session')).toMatchObject({
    alive: true,
    lastMsg: 'auth revision 2 applies at the next launch',
  });
});

test('it shows every restored harness on a host that rebinds during the first restore that its auth revision applies at the next launch', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
      ],
      defaultTarget: 'box',
      restoreBootTimeoutMs: 10,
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a2',
    parent: parentID,
  });

  const childID = String(getRecord(child, 'session')['id']);

  judgeSelected = true;

  await daemon.restart();

  const logged = daemon.logs.length;

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  // The stub agent never reports it booted, so the sub-session only starts once the parent's boot cap runs out.
  await waitFor(() => {
    const woken = daemon.logs.slice(logged).filter((line) => line.startsWith('atc: wake of'));

    expect(woken).toHaveLength(2);
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toStrictEqual({
    sessions: expect.toIncludeSameMembers([
      expect.objectContaining({
        id: parentID,
        mode: 'pty',
        lastMsg: 'auth revision 2 applies at the next launch',
      }),
      expect.objectContaining({
        id: childID,
        mode: 'pty',
        lastMsg: 'auth revision 2 applies at the next launch',
      }),
    ]),
  });
});

test('it shows a harness restored after a daemon restart that its auth revision applies at the next launch, and not a harness that launched under the rebind', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
      ],
      defaultTarget: 'box',
      restoreBootTimeoutMs: 10,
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

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a2',
    parent: parentID,
  });

  const childID = String(getRecord(child, 'session')['id']);

  const childStart = ctx.port.sessionRequests.find(
    (request) => request.kind === 'start' && request.env['ATC_SESSION_ID'] === childID,
  );

  invariant(childStart?.kind === 'start', 'the sub-session sent no start request');

  const childSocket = childStart.env['ATC_SOCKET'];

  invariant(childSocket !== undefined, 'the sub-session started without a hook socket');

  await daemon.client.sendRequest('session.kill', { session: childID });

  // A kill answers before the harness's process ends, and a revive before
  // that end would attach to the dying process. The hook socket goes once
  // the end has run.
  await waitFor(() => {
    expect(existsSync(childSocket)).toBeFalse();
  });

  judgeSelected = true;

  await daemon.client.sendRequest('session.adopt', { session: childID, cols: 80, rows: 24 });
  await daemon.restart();

  const logged = daemon.logs.length;

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  // A revive logs its wake once its harness's start settles and its launch
  // revision is recorded.
  await waitFor(() => {
    const woken = daemon.logs.slice(logged).filter((line) => line.startsWith('atc: wake of'));

    expect(woken).toHaveLength(2);
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toStrictEqual({
    sessions: expect.toIncludeSameMembers([
      expect.objectContaining({
        id: parentID,
        mode: 'pty',
        lastMsg: 'auth revision 2 applies at the next launch',
      }),
      expect.objectContaining({
        id: childID,
        mode: 'pty',
        lastMsg: 'revived',
      }),
    ]),
  });
});

test('it restarts a suspended harness under the revision a revive rebinds a changed selection to', async () => {
  const ctx = await setupTest();

  const rebinding = ctx.createRebindingProvider();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-runtime-auth-daemon-',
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
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: rebinding },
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

  await daemon.client.sendRequest('session.kill', { session: id });

  judgeSelected = true;

  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  const got = await daemon.client.sendRequest('session.get', { session: id });

  const [started] = ctx.port.sessionRequests;

  invariant(started !== undefined);

  expect(getRecord(got, 'session')).toMatchObject({ mode: 'pty', lastMsg: 'revived' });

  expect(ctx.port.getProcessArgv(started.name, started.session)).toStrictEqual([
    'sh',
    '-c',
    'echo "revision 2"; exec sleep 30',
  ]);
});

test("it ends a headless Claude turn on an imp with the end its process printed, from a command that reads its settings and bridge mod from the session's guest folder", async () => {
  const temporaryDirectory = createTempDir('atc-imp-headless-claude-');
  const port = createStubImpPort();
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'guest-bin'));
  const streamPath = join(temporaryDirectory.path, 'stream.jsonl');
  const argvPath = join(temporaryDirectory.path, 'claude-argv.txt');

  writeFileSync(streamPath, `${buildRecordedClaudeStream('result').join('\n')}\n`);

  const claude = createStubBin(join(temporaryDirectory.path, 'bin'), 'claude', {
    script: `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvPath}'\ncat > /dev/null\ncat '${streamPath}'\n`,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-imp-headless-claude-daemon-',
    options: (paths) => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { bin: claude.path } } }),
        buildMockHostServices(),
        {
          stateDir: join(paths.directory, 'state'),
          homeDir: join(paths.directory, 'home'),
          bridgeTarget: join(paths.directory, 'atc-bridge'),
        },
      ),
      targets: [
        {
          id: 'box',
          kind: 'imp',
          options: {},
          identity: 'imp:test',
          provider: createImpProvider(
            port,
            { guestDir: join(temporaryDirectory.path, 'g'), guestATC: clis.atc },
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
    mode: 'headless',
    prompt: 'what is two plus two',
    target: 'box',
  });

  const session = String(getRecord(spawned, 'session')['id']);

  const got = await waitFor(async () => {
    const answer = await daemon.client.sendRequest('session.get', { session, turn: 1 });

    expect(getRecord(answer, 'turn')['state']).toBe('ended');

    return answer;
  });

  const args = readFileSync(argvPath, 'utf8').split('\n');
  const settings = args[args.indexOf('--settings') + 1] ?? '';
  const bridge = args[args.indexOf('--plugin-dir') + 1] ?? '';
  const guestFolder = join(temporaryDirectory.path, 'g', 'sessions', session);

  expect({
    end: getRecord(getRecord(got, 'turn'), 'end')['kind'],
    settings,
    bridge,
    written: [existsSync(settings), existsSync(join(bridge, '.claude-plugin', 'plugin.json'))],
  }).toStrictEqual({
    end: 'result',
    settings: join(guestFolder, 'settings.json'),
    bridge: join(guestFolder, 'atc-bridge'),
    written: [true, true],
  });
});

test.each([
  ['its own repo', ['widgets']],
  ['every repo', 'all'],
] as const)(
  'it leaves the imp a binding readies holding a github-app grant scoped to %s',
  async (_label, repositories) => {
    const ctx = await setupTest();
    const github = await startStubGitHub();
    const impd = await startTestImpd({ env: { IMP_BROKER_TEST_UPSTREAMS: github.upstreamsPath } });

    registerTestCleanup(impd.stop);

    await impd.seedImage('ubuntu');

    await impd.client.secrets.add({
      kind: 'github-app',
      name: 'gh-build',
      value: github.privateKey,
      githubApp: { clientId: 'Iv1.stub' },
    });

    const token = await impd.client.tokens.create({
      name: 'atc-runtime',
      scope: 'manage',
      imps: ['atc-*'],
      grantable: ['gh-build'],
    });

    const broker = ctx.createImpdBroker(impd.url, token.secret);

    const store = await openTestStateStore(join(ctx.directory, 'state.db'));

    registerTestCleanup(() => store.stop());

    await createRuntimeAuthBinder(store, []).createBinding(broker, {
      hostKey: toSessionID('s1'),
      target: 'box',
      targetIdentity: 'imp:test',
      binding: buildMockAuthBinding({
        profiles: ['github-build'],
        secrets: [
          {
            secret: 'gh-build',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories },
          },
        ],
        hash: 'h1',
      }),
    });

    const grants = await impd.client.grants.details({
      name: broker.getHostName(toSessionID('s1')),
    });

    expect(grants).toStrictEqual([
      expect.objectContaining({
        secret: 'gh-build',
        scope: { kind: 'github-app', owner: 'acme', repositories },
        filter: null,
      }),
    ]);
  },
);

test('it grants a github-app secret again on a rebind to the held scope when the held grant carries a filter, clearing the filter', async () => {
  const ctx = await setupTest();
  const github = await startStubGitHub();
  const impd = await startTestImpd({ env: { IMP_BROKER_TEST_UPSTREAMS: github.upstreamsPath } });

  registerTestCleanup(impd.stop);

  await impd.seedImage('ubuntu');

  await impd.client.secrets.add({
    kind: 'github-app',
    name: 'gh-build',
    value: github.privateKey,
    githubApp: { clientId: 'Iv1.stub' },
  });

  const token = await impd.client.tokens.create({
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['gh-build'],
  });

  const broker = ctx.createImpdBroker(impd.url, token.secret);

  const store = await openTestStateStore(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => store.stop());

  const binder = createRuntimeAuthBinder(store, []);
  const name = broker.getHostName(toSessionID('s1'));

  const attemptID = await binder.createBinding(broker, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'imp:test',
    binding: buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        },
      ],
      hash: 'h1',
    }),
  });

  await binder.updateReady(toSessionID('s1'), attemptID);

  await broker.createGrant(
    name,
    'gh-build',
    { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
    { methods: ['GET'] },
  );

  await binder.updateBinding(
    broker,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        },
      ],
      hash: 'h2',
    }),
  );

  const grants = await impd.client.grants.details({ name });

  expect(grants).toStrictEqual([
    expect.objectContaining({
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      filter: null,
    }),
  ]);
});

test('it puts back the scope and filter the imp held when a rebind that granted a github-app secret again fails', async () => {
  const ctx = await setupTest();
  const github = await startStubGitHub();
  const impd = await startTestImpd({ env: { IMP_BROKER_TEST_UPSTREAMS: github.upstreamsPath } });

  registerTestCleanup(impd.stop);

  await impd.seedImage('ubuntu');

  await impd.client.secrets.add({
    kind: 'github-app',
    name: 'gh-build',
    value: github.privateKey,
    githubApp: { clientId: 'Iv1.stub' },
  });

  await impd.client.secrets.add({
    kind: 'static',
    name: 'glm',
    value: 'glm-value',
    rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
  });

  const token = await impd.client.tokens.create({
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['gh-build', 'glm'],
  });

  const broker = ctx.createImpdBroker(impd.url, token.secret);

  const store = await openTestStateStore(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => store.stop());

  const binder = createRuntimeAuthBinder(store, []);
  const name = broker.getHostName(toSessionID('s1'));

  const attemptID = await binder.createBinding(broker, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'imp:test',
    binding: buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: 'all' },
        },
      ],
      hash: 'h1',
    }),
  });

  await binder.updateReady(toSessionID('s1'), attemptID);

  await broker.createGrant(
    name,
    'gh-build',
    { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
    { methods: ['GET'] },
  );

  impd.fail(
    'grants/add',
    { status: 500, body: { message: 'impd unavailable' } },
    { when: (input) => isRecord(input) && input['secret'] === 'glm' },
  );

  await binder
    .updateBinding(
      broker,
      toSessionID('s1'),
      buildMockAuthBinding({
        profiles: ['github-build', 'glm'],
        secrets: [
          {
            secret: 'gh-build',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories: ['gadgets'] },
          },
          {
            secret: 'glm',
            kind: 'custom',
            rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
          },
        ],
        hash: 'h2',
      }),
    )
    .catch(() => null);

  const grants = await impd.client.grants.details({ name });

  expect(grants).toStrictEqual([
    expect.objectContaining({
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      filter: { methods: ['GET'] },
    }),
  ]);
});

test.each([
  ['grants nothing again on a rebind to the scope the imp holds', ['widgets'], 0],
  ['grants again on a rebind to another scope', 'all', 1],
] as const)('it %s through the imp target', async (_label, repositories, grantsAdded) => {
  const ctx = await setupTest();
  const github = await startStubGitHub();
  const impd = await startTestImpd({ env: { IMP_BROKER_TEST_UPSTREAMS: github.upstreamsPath } });

  registerTestCleanup(impd.stop);

  await impd.seedImage('ubuntu');

  await impd.client.secrets.add({
    kind: 'github-app',
    name: 'gh-build',
    value: github.privateKey,
    githubApp: { clientId: 'Iv1.stub' },
  });

  const token = await impd.client.tokens.create({
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['gh-build'],
  });

  const broker = ctx.createImpdBroker(impd.url, token.secret);

  const store = await openTestStateStore(join(ctx.directory, 'state.db'));

  registerTestCleanup(() => store.stop());

  const binder = createRuntimeAuthBinder(store, []);
  const name = broker.getHostName(toSessionID('s1'));

  const attemptID = await binder.createBinding(broker, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'imp:test',
    binding: buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        },
      ],
      hash: 'h1',
    }),
  });

  await binder.updateReady(toSessionID('s1'), attemptID);

  const before = impd.calls.length;

  await binder.updateBinding(
    broker,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories },
        },
      ],
      hash: 'h2',
    }),
  );

  const grants = await impd.client.grants.details({ name });

  expect({
    added: impd.calls.slice(before).filter((call) => call.procedure === 'grants/add').length,
    grants,
  }).toStrictEqual({
    added: grantsAdded,
    grants: [
      expect.objectContaining({
        secret: 'gh-build',
        scope: { kind: 'github-app', owner: 'acme', repositories },
        filter: null,
      }),
    ],
  });
});
