import { expect, onTestFinished, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AgentEntry } from '@atc/config';
import { LOCAL_TARGET } from '@atc/config';
import { buildMockAgentEntry } from '@atc/config/test-utils/build-mock-agent-entry';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { getString } from '@atc/core/test-utils/get-string';
import { readJSONRecord } from '@atc/core/test-utils/read-json-record';
import { writeStubProgram } from '@atc/core/test-utils/write-stub-program';
import { buildExecutionTargets } from '@atc/daemon';
import { buildStubBrokeredAgentAdapter } from '@atc/daemon/test-utils/build-stub-brokered-agent-adapter';
import type { TestDaemonConfig } from '@atc/daemon/test-utils/start-test-daemon';
import { IMP_PLUGIN, buildReporterSocketBase, createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { getOnlyImpName } from '@atc/execution-imp/test-utils/get-only-imp-name';
import { LOCAL_PTY_PLUGIN, createLocalPTYProvider } from '@atc/execution-local';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { ID_RULES, collectUnruledIDPaths } from '@atc/gateway';
import { createStubEchoClaude } from '@atc/harness-claude/test-utils/create-stub-echo-claude';
import { createPiAdapter } from '@atc/harness-pi';
import { PI_DURABLE_VERSION, createPiSessionStore } from '@atc/harness-pi/store';
import { createStubPiHost } from '@atc/harness-pi/test-utils/create-stub-pi-host';
import type { StubPiStep } from '@atc/harness-pi/test-utils/create-stub-pi-host';
import { createTransportCaller, runTool } from '@atc/mcp';
import { createTestFleetClient } from '@atc/mcp/test-utils/create-test-fleet-client';
import { getHostCredentials } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { createDaemonClient } from '@atc/protocol/client';
import { openBridgeLineSocket } from '@atc/protocol/session';
import { buildTargetIdentity, createStateStore } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { toSessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createShippedExecutionProvider } from './create-shipped-execution-provider';
import { loadExecutionPlugins } from './load-execution-plugins';

function setupTest() {
  const port = createStubImpPort();

  // The stub port stands in for the impd client the plugin would build, and the shipped provider
  // module builds everything around it.
  const createImpTarget = (
    directory: string,
    id: string,
    guestDir: string,
    settings: Omit<NonNullable<Parameters<typeof createImpProvider>[2]>, 'version'> & {
      readonly rebindChangedAuth?: boolean;
      readonly guestATC?: string;
    } = {},
  ) => {
    const { rebindChangedAuth, guestATC, ...runtime } = settings;

    const plugin = {
      ...IMP_PLUGIN,
      create: (_config: unknown, host: Parameters<typeof IMP_PLUGIN.create>[1]) =>
        createImpProvider(
          port,
          {
            guestDir,
            ...(rebindChangedAuth === undefined ? {} : { rebindChangedAuth }),
            ...(guestATC === undefined ? {} : { guestATC }),
          },
          { ...runtime, version: host.version },
        ),
    };

    const [target] = buildExecutionTargets([{ id, provider: 'imp', options: {} }], (config) =>
      createShippedExecutionProvider({
        plugins: [plugin],
        config,
        host: buildMockHostServices({ version: '1.0.0' }),
        stateDir: directory,
        env: {},
        authProfiles: new Map(),
      }),
    ).targets;

    invariant(target);

    return target;
  };

  const startDaemon = () =>
    startTestDaemon({
      prefix: 'atc-daemon-imp-',
      options: (paths) => {
        const fakeClaude = createStubEchoClaude(paths.directory);

        return {
          adapter: buildMockAgentAdapter({
            takesMessages: true,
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
            createImpTarget(paths.directory, 'box', join(paths.directory, 'g'), {
              reconnectDelaysMs: [0, 0, 0],
              reattachWindowMs: 100,
            }),
          ],
          defaultTarget: 'box',

          restoreRetryDelaysMs: [0],
        };
      },
    });

  // A daemon whose pi agent runs on the imp target alone. The image's atc prints the daemon's
  // version, and runs the stand-in pi host, with a scripted model, for `pi-host`, after it notes the
  // Anthropic subscription variable the host starts with. The entry can name the `claude` profile.
  const startPiDaemon = async (
    turns: Readonly<Record<number, readonly StubPiStep[]>>,
    entry: Partial<AgentEntry> = {},
  ) => {
    const stateDir = createTempDir('atc-pi-imp-state-').path;
    const host = createStubPiHost(stateDir, turns);
    const store = createPiSessionStore({ stateDir, idleMs: 60_000 });
    const [runtime = '', hostScript = ''] = host.atcArgv;
    const credentialFile = join(stateDir, 'host-oauth-token');

    const guestATC = writeStubProgram(
      createTempDir('atc-pi-imp-bin-').path,
      'atc',
      [
        '#!/bin/sh',
        'if [ "$1" = --version ]; then echo 1.0.0; exit 0; fi',
        `if [ "$1" = pi-host ]; then printf '%s' "$ANTHROPIC_OAUTH_TOKEN" > "${credentialFile}"; shift; exec "${runtime}" "${hostScript}" "$@"; fi`,
        'exit 1',
        '',
      ].join('\n'),
    );

    const claude = buildMockAuthProfile({
      name: 'claude',
      secret: 'claude',
      host: 'api.anthropic.com',
      header: 'authorization',
      scheme: 'bearer',
    });

    const daemon = await startTestDaemon({
      prefix: 'atc-pi-imp-',
      options: (paths) => ({
        adapter: createPiAdapter(
          buildMockAgentEntry({
            id: 'pi',
            kind: 'pi',
            args: [...host.args],
            model: 'anthropic/claude-test',
            ...entry,
          }),
          ['atc'],
          new Map([['claude', claude]]),
        ),
        sessionStores: [store],
        targets: [
          createImpTarget(paths.directory, 'box', join(paths.directory, 'g'), {
            guestATC,
            atcBinary: null,
            reconnectDelaysMs: [0, 0, 0],
          }),
        ],
        defaultTarget: 'box',
      }),
    });

    return {
      daemon,
      port,
      getStoreFile: (session: string) => join(stateDir, 'pi', session, 'store.sqlite'),
      readHostCredential: () => readFileSync(credentialFile, 'utf8'),

      // A cold boot or a new imp clears the guest folder, so the stand-in impd's guest loses it too.
      clearGuest: () => {
        rmSync(join(daemon.directory, 'g'), { recursive: true, force: true });
      },
      getBridgeSocket: (session: string) =>
        `${buildReporterSocketBase(join(daemon.directory, 'g'), session)}.sock`,
      spawn: async (prompt: string) => {
        const spawned = await daemon.client.sendRequest('session.spawn', {
          cwd: daemon.directory,
          agent: 'pi',
          mode: 'headless',
          prompt,
        });

        return getString(getRecord(spawned, 'session'), 'id');
      },
      submit: (session: string, text: string) =>
        daemon.client.sendRequest('session.submit', { session, text }),
      readTurn: (session: string, turn: number) =>
        waitFor(async () => {
          const answer = await daemon.client.sendRequest('session.get', { session, turn });

          expect(getRecord(answer, 'turn')['state']).toBe('ended');

          return getRecord(answer, 'turn')['end'];
        }),
      readConversation: async (session: string) => {
        const answer = await daemon.client.sendRequest('session.get', { session });

        return getRecord(answer, 'session')['agentSessionID'];
      },
      waitForHang: (turn: number) =>
        waitFor(() => {
          expect(host.probeHang(turn)).toBeTrue();
        }),
    };
  };

  return {
    port,
    createImpTarget,
    startPiDaemon,
    boxIdentity: buildTargetIdentity('imp', {}, IMP_PLUGIN.identity),
    startDaemon,
    startProviderDaemon: <const Config extends TestDaemonConfig>(config: Config) =>
      startTestDaemon<Config>({ prefix: 'atc-daemon-provider-', ...config }),
  };
}

test('it builds the shipped provider a target entry selects', () => {
  const built = createShippedExecutionProvider({
    plugins: [LOCAL_PTY_PLUGIN, IMP_PLUGIN],
    config: {
      id: 'cloud',
      provider: 'imp',
      options: { url: 'http://impd.example:7070', tokenEnv: 'FIXTURE_IMP_TOKEN' },
    },
    host: buildMockHostServices({ version: '1.0.0' }),
    stateDir: createTempDir('atc-shipped-provider-').path,
    env: { FIXTURE_IMP_TOKEN: 'fixture-token' },
    authProfiles: new Map(),
  });

  onTestFinished(async () => {
    await built.provider?.dispose();
  });

  expect(built.provider?.kind).toBe('imp');
  expect(built.problem).toBeNull();
});

test('it gives a target whose imp provider builds the identity its stored sessions hold', () => {
  const built = buildExecutionTargets(
    [
      {
        id: 'cloud',
        provider: 'imp',
        options: {
          url: 'http://impd.example:7070',
          tokenEnv: 'EXAMPLE_TOKEN',
          image: 'dev',
          memoryMib: 4096,
          guestATC: 'bundled',
          rebindChangedAuth: true,
          dropSysAdmin: true,
          trustClonedWorkspace: true,
        },
      },
    ],
    (config) =>
      createShippedExecutionProvider({
        plugins: [LOCAL_PTY_PLUGIN, IMP_PLUGIN],
        config,
        host: buildMockHostServices({ version: '1.0.0' }),
        stateDir: createTempDir('atc-shipped-provider-').path,
        env: { EXAMPLE_TOKEN: 'fixture-token' },
        authProfiles: new Map(),
      }),
  );

  onTestFinished(async () => {
    await built.targets[0]?.provider?.dispose();
  });

  expect(built.targets[0]?.provider?.kind).toBe('imp');
  expect(built.targets[0]?.identity).toBe('imp:reach-v1:6b55bacee6685673');
});

test('it builds no provider and the problem for an imp entry whose token variable is unset', () => {
  const built = createShippedExecutionProvider({
    plugins: [LOCAL_PTY_PLUGIN, IMP_PLUGIN],
    config: {
      id: 'box',
      provider: 'imp',
      options: { url: 'http://127.0.0.1:9', tokenEnv: 'ATC_TEST_IMP_TOKEN' },
    },
    host: buildMockHostServices({ version: '1.0.0' }),
    stateDir: createTempDir('atc-shipped-provider-').path,
    env: {},
    authProfiles: new Map(),
  });

  expect(built).toStrictEqual({
    provider: null,
    problem:
      'target "box" reads its impd token from ATC_TEST_IMP_TOKEN, which is unset or empty in the daemon\'s environment',
    identityRule: {
      version: 'reach-v1',
      ignoredOptions: [
        'image',
        'memoryMib',
        'maxMemoryMib',
        'guestATC',
        'rebindChangedAuth',
        'sessionEnv',
        'cloneMirror',
      ],
    },
    placeParts: { scope: 'shared', version: 'place-v1', parts: { url: 'http://127.0.0.1:9' } },
  });
});

test('it builds no provider and no problem for a kind this build ships no plugin for', () => {
  const built = createShippedExecutionProvider({
    plugins: [LOCAL_PTY_PLUGIN, IMP_PLUGIN],
    config: { id: 'far', provider: 'teleport', options: {} },
    host: buildMockHostServices({ version: '1.0.0' }),
    stateDir: createTempDir('atc-shipped-provider-').path,
    env: {},
    authProfiles: new Map(),
  });

  expect(built).toStrictEqual({ provider: null, problem: null });
});

test('it shows an error on each imp target when a profile has a secret name impd refuses', () => {
  const profile = buildMockAuthProfile({ name: 'notes', secret: 'Notes_Key' });

  const built = buildExecutionTargets(
    [
      { id: 'cloud', provider: 'imp', options: { url: 'http://impd.example:7070' } },
      { id: 'lab', provider: 'imp', options: { url: 'http://impd.example:7071' } },
      { id: 'local', provider: 'local-pty', options: {} },
    ],
    (config) =>
      createShippedExecutionProvider({
        plugins: [LOCAL_PTY_PLUGIN, IMP_PLUGIN],
        config,
        host: buildMockHostServices({ version: '1.0.0' }),
        stateDir: createTempDir('atc-shipped-provider-').path,
        env: {},
        authProfiles: new Map([['notes', profile]]),
      }),
  );

  onTestFinished(async () => {
    await built.targets[2]?.provider?.dispose();
  });

  expect(built.errors).toStrictEqual([
    {
      scope: 'target',
      target: 'cloud',
      problem:
        'target "cloud" cannot use authProfiles.notes: its secret must be a lowercase letter followed by up to 30 lowercase letters, digits or hyphens, the secret names impd accepts',
    },
    {
      scope: 'target',
      target: 'lab',
      problem:
        'target "lab" cannot use authProfiles.notes: its secret must be a lowercase letter followed by up to 30 lowercase letters, digits or hyphens, the secret names impd accepts',
    },
  ]);
});

test('it shows no error for a profile with a secret name impd refuses when no imp target is configured', () => {
  const profile = buildMockAuthProfile({ name: 'notes', secret: 'Notes_Key' });

  const built = buildExecutionTargets(
    [{ id: 'local', provider: 'local-pty', options: {} }],
    (config) =>
      createShippedExecutionProvider({
        plugins: [LOCAL_PTY_PLUGIN, IMP_PLUGIN],
        config,
        host: buildMockHostServices({ version: '1.0.0' }),
        stateDir: createTempDir('atc-shipped-provider-').path,
        env: {},
        authProfiles: new Map([['notes', profile]]),
      }),
  );

  onTestFinished(async () => {
    await built.targets[0]?.provider?.dispose();
  });

  expect(built.errors).toStrictEqual([]);
  expect(built.targets[0]?.provider?.kind).toBe('local-pty');
});

test("it runs a sub-session on its parent's target as another session in its parent's imp", async () => {
  const ctx = setupTest();

  const daemon = await ctx.startProviderDaemon({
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
          ...['box', 'other'].map((id) =>
            ctx.createImpTarget(paths.directory, id, join(paths.directory, id)),
          ),
        ],
        defaultTarget: 'local',
      };
    },
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
    parent: getRecord(parent, 'session')['id'],
  });

  const imps = ctx.port.collectImpNames();
  const names = ctx.port.sessionRequests.map((request) => request.name);
  const sessions = [...new Set(ctx.port.sessionRequests.map((request) => request.session))];

  expect<readonly unknown[]>(imps).toStrictEqual([expect.any(String)]);
  expect<readonly unknown[]>(names).toStrictEqual([imps[0], imps[0]]);
  expect<readonly unknown[]>(sessions).toStrictEqual([expect.any(String), expect.any(String)]);
});

test("it puts a parent's imp to sleep once its only session is killed", async () => {
  const ctx = setupTest();

  const daemon = await ctx.startProviderDaemon({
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
          ...['box', 'other'].map((id) =>
            ctx.createImpTarget(paths.directory, id, join(paths.directory, id)),
          ),
        ],
        defaultTarget: 'local',
      };
    },
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.kill', {
    session: getRecord(parent, 'session')['id'],
  });

  expect(ctx.port.findState(String(imp))).toBe('sleeping');
});

test("it wakes a sleeping parent's imp to start a sub-session there", async () => {
  const ctx = setupTest();

  const daemon = await ctx.startProviderDaemon({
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
          ...['box', 'other'].map((id) =>
            ctx.createImpTarget(paths.directory, id, join(paths.directory, id)),
          ),
        ],
        defaultTarget: 'local',
      };
    },
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  const parentID = getRecord(parent, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.kill', { session: parentID });

  const before = ctx.port.findState(String(imp));

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
    parent: parentID,
  });

  expect(before).toBe('sleeping');
  expect<readonly unknown[]>(ctx.port.collectImpNames()).toStrictEqual([imp]);
  expect(ctx.port.findState(String(imp))).toBe('running');
});

test('it gives a sub-session without a target a host of its own on the default target', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startProviderDaemon({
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
          ...['box', 'other'].map((id) =>
            ctx.createImpTarget(paths.directory, id, join(paths.directory, id)),
          ),
        ],
        defaultTarget: 'local',
      };
    },
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent: getRecord(parent, 'session')['id'],
  });

  expect(getRecord(getRecord(child, 'session'), 'locator')).toMatchObject({ targetID: 'local' });
  expect<readonly unknown[]>(ctx.port.collectImpNames()).toStrictEqual([expect.any(String)]);
  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([expect.anything()]);
});

test('it gives a sub-session on another imp target an imp of its own', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startProviderDaemon({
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
          ...['box', 'other'].map((id) =>
            ctx.createImpTarget(paths.directory, id, join(paths.directory, id)),
          ),
        ],
        defaultTarget: 'local',
      };
    },
  });

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'other',
    parent: getRecord(parent, 'session')['id'],
  });

  expect(ctx.port.collectImpNames()).toHaveLength(2);
});

test('it streams the output of a session harness on the local pty provider', async () => {
  const ctx = setupTest();
  const provider = createLocalPTYProvider();

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: ['-c', 'echo FAKE_CLAUDE_UP; while read -r line; do echo "GOT:$line"; done'],
        }),
      }),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await daemon.client.sendRequest('session.attach', {
    session: getRecord(spawned, 'session')['id'],
    cols: 80,
    rows: 24,
  });

  await waitFor(() => {
    expect(
      daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    ).toInclude('FAKE_CLAUDE_UP');
  });
});

test('it types input into a session harness on the local pty provider', async () => {
  const ctx = setupTest();
  const provider = createLocalPTYProvider();

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'bash',
          args: ['-c', 'echo FAKE_CLAUDE_UP; while read -r line; do echo "GOT:$line"; done'],
        }),
      }),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.input', { session: id, data: 'ping\r' });

  await waitFor(() => {
    expect(
      daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    ).toInclude('GOT:ping');
  });
});

test('it kills a session harness on the local pty provider', async () => {
  const ctx = setupTest();
  const provider = createLocalPTYProvider();

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id, state: 'exited', alive: false })],
  });
});

test('it refuses a spawn with unsupported_operation when the provider cannot spawn', async () => {
  const ctx = setupTest();

  const provider = createStubExecutionProvider({
    kind: 'no-spawn',
    capabilities: { spawn: false },
  });

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await Promise.allSettled([spawned]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawned).rejects.toMatchObject({ code: 'unsupported_operation' });
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses input with unsupported_operation when the provider takes no input', async () => {
  const ctx = setupTest();

  const provider = createStubExecutionProvider({
    kind: 'no-input',
    capabilities: { input: false },
  });

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const input = daemon.client.sendRequest('session.input', {
    session: getRecord(spawned, 'session')['id'],
    data: 'ping\r',
  });

  expect(input).rejects.toMatchObject({ code: 'unsupported_operation' });
});

test('it refuses a kill with unsupported_operation when the provider cannot end a harness', async () => {
  const ctx = setupTest();
  const provider = createStubExecutionProvider({ kind: 'no-kill', capabilities: { kill: false } });

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const killed = daemon.client.sendRequest('session.kill', { session: id });

  await Promise.allSettled([killed]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(killed).rejects.toMatchObject({ code: 'unsupported_operation' });
  expect(listed).toStrictEqual({ sessions: [expect.objectContaining({ id, alive: true })] });
});

test('it refuses an attach with unsupported_operation when the provider streams no output', async () => {
  const ctx = setupTest();

  const provider = createStubExecutionProvider({
    kind: 'no-attach',
    capabilities: { attach: false },
  });

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const attach = daemon.client.sendRequest('session.attach', {
    session: getRecord(spawned, 'session')['id'],
    cols: 80,
    rows: 24,
  });

  expect(attach).rejects.toMatchObject({ code: 'unsupported_operation' });
});

test('it takes a resize from an attached client on a provider that cannot resize', async () => {
  const ctx = setupTest();

  const provider = createStubExecutionProvider({
    kind: 'no-resize',
    capabilities: { resize: false },
  });

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });

  const resized = await daemon.client.sendRequest('session.resize', {
    session: id,
    cols: 120,
    rows: 40,
  });

  expect(resized).toStrictEqual({});

  await waitFor(() => {
    expect(daemon.events).toPartiallyContain({ ev: 'SessionResized', cols: 120, rows: 40 });
  });
});

test('it puts the host of a killed session to sleep on a provider that can suspend it', async () => {
  const ctx = setupTest();

  const provider = createStubExecutionProvider({
    kind: 'sleepy',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const listed = await daemon.client.sendRequest('session.list');

  expect<readonly unknown[]>(provider.suspended).toStrictEqual([id]);

  expect(listed).toStrictEqual({
    sessions: [
      expect.objectContaining({
        id,
        state: 'exited',
        lastMsg: 'asleep',
        alive: false,
        lifecycle: { desired: 'sleep', vm: 'asleep', harness: 'suspended', attachment: 'detached' },
      }),
    ],
  });
});

test('it refuses a second kill with confirmation_required on a provider that can destroy the host', async () => {
  const ctx = setupTest();

  const provider = createStubExecutionProvider({
    kind: 'sleepy',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const killedAgain = daemon.client.sendRequest('session.kill', { session: id });

  await Promise.allSettled([killedAgain]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(killedAgain).rejects.toMatchObject({
    code: 'confirmation_required',
    data: { session: id },
  });

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id, lastMsg: 'asleep' })],
  });
});

test('it keeps a session running when its host refuses to sleep', async () => {
  const ctx = setupTest();

  const provider = createStubExecutionProvider({
    kind: 'sleepy',
    capabilities: { suspend: true, destroy: true },
  });

  provider.setSuspendFailure(
    new AtcError('host_leased', 'another owner keeps the host awake', {
      leases: [],
      otherCount: 1,
    }),
  );

  const daemon = await ctx.startProviderDaemon({
    prefix: 'atc-daemon-provider-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const killed = daemon.client.sendRequest('session.kill', { session: id });

  await Promise.allSettled([killed]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(killed).rejects.toMatchObject({
    code: 'host_leased',
    data: { leases: [], otherCount: 1 },
  });

  expect(listed).toStrictEqual({
    sessions: [
      expect.objectContaining({
        id,
        state: 'working',
        alive: true,
        lifecycle: { desired: 'run', vm: 'awake', harness: 'running', attachment: 'attached' },
      }),
    ],
  });
});

test.each([
  {
    provider: 'imp',
    options: { url: 'http://impd.example:7070', tokenEnv: 'FIXTURE_IMP_TOKEN' },
    kind: 'broker',
  },
  { provider: 'local-pty', options: {}, kind: 'none' },
])('it builds the shipped $provider provider with $kind host credentials', async (row) => {
  const config = { id: 'target', provider: row.provider, options: row.options };

  const built = createShippedExecutionProvider({
    plugins: await loadExecutionPlugins([config]),
    config,
    host: buildMockHostServices({ version: '1.0.0' }),
    stateDir: createTempDir('atc-shipped-provider-').path,
    env: { FIXTURE_IMP_TOKEN: 'fixture-token' },
    authProfiles: new Map(),
  });

  onTestFinished(async () => {
    await built.provider?.dispose();
  });

  invariant(built.provider);

  expect(getHostCredentials(built.provider).kind).toBe(row.kind);
});

test('it logs how long each step of a spawn on an imp took', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const spawned = await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory });

  const id = String(getRecord(spawned, 'session')['id']);

  expect<readonly unknown[]>(
    daemon.logs.filter((line) => line.startsWith('atc: spawn of session')),
  ).toStrictEqual([
    expect.stringMatching(
      new RegExp(
        String.raw`^atc: spawn of session ${id} on target 'box' took impd-version \d+, inspect-imp \d+, create-imp \d+, lease \d+, guest-atc \d+, record \d+, harness-start \d+, total \d+$`,
        'u',
      ),
    ),
  ]);
});

test('it logs how long each step of a wake on an imp took', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'agent-session-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  expect<readonly unknown[]>(
    daemon.logs.filter((line) => line.startsWith('atc: wake of session')),
  ).toStrictEqual([
    expect.stringMatching(
      new RegExp(
        String.raw`^atc: wake of session ${id} on target 'box' took impd-version \d+, inspect-imp \d+, lease \d+, guest-atc \d+, record \d+, harness-start \d+, total \d+$`,
        'u',
      ),
    ),
  ]);
});

test('it starts each top-level session in an imp of its own', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 80, rows: 24 });

  expect(ctx.port.collectImpNames()).toHaveLength(2);
});

test("it runs a sub-session in its parent's imp", async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent: getRecord(parent, 'session')['id'],
  });

  const names = ctx.port.collectImpNames();

  expect(names).toHaveLength(1);

  expect<readonly unknown[]>(ctx.port.sessionRequests.map((request) => request.name)).toStrictEqual(
    [names[0], names[0]],
  );
});

test('it releases its own lease before it puts the imp of a killed session to sleep', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const probe = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    probe.stop();
  });

  const hello = await probe.sendHello(daemon.build);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.kill', { session: id });

  expect(
    ctx.port.calls.filter((call) => call.startsWith('leases.') || call.startsWith('imps.sleep')),
  ).toStrictEqual([
    `leases.acquire ${imp} atc-${String(hello['daemonID'])}`,
    `leases.release ${imp} atc-${String(hello['daemonID'])}`,
    `imps.sleep ${imp}`,
  ]);

  expect(ctx.port.findState(String(imp))).toBe('sleeping');

  expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [
      {
        id,
        state: 'exited',
        lastMsg: 'asleep',
        lifecycle: { desired: 'sleep', vm: 'asleep', harness: 'suspended', attachment: 'detached' },
      },
    ],
  });
});

test('it keeps a session running and takes its lease back when another owner leases the imp', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const probe = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    probe.stop();
  });

  const hello = await probe.sendHello(daemon.build);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();

  ctx.port.acquireOtherLease(String(imp), 'token:other', 'build', 60);

  const killed = daemon.client.sendRequest('session.kill', { session: id });

  expect(killed).rejects.toMatchObject({
    code: 'host_leased',
    data: { leases: [], otherCount: 1 },
  });

  expect(ctx.port.calls.filter((call) => call.startsWith('leases.'))).toStrictEqual([
    `leases.acquire ${imp} atc-${String(hello['daemonID'])}`,
    `leases.release ${imp} atc-${String(hello['daemonID'])}`,
    `leases.acquire ${imp} atc-${String(hello['daemonID'])}`,
  ]);

  expect(ctx.port.findState(String(imp))).toBe('running');

  expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, state: 'working', alive: true }],
  });
});

test('it keeps the imp of a session when a forget carries no confirm token', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.forget', { session: id });

  expect(ctx.port.collectImpNames()).toHaveLength(1);
});

test('it destroys the imp of a session once a forget carries its confirm token', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  await daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  expect(ctx.port.collectImpNames()).toBeEmpty();
});

test('it starts a remote harness with only the variables atc sets, never the daemon environment', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  updateEnv('ATC_TEST_DAEMON_CANARY', 'daemon-only');
  updateEnv('ATC_TEST_WORKSPACE_TOKEN', 'fixture-not-a-secret');
  updateEnv('OTEL_RESOURCE_ATTRIBUTES', 'service.namespace=lab');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const spawnedID = String(getRecord(spawned, 'session')['id']);
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  expect<Readonly<Record<string, unknown>>>(request.env).toStrictEqual({
    ATC_BRIDGE: '1',
    ATC_OUTBOX: expect.stringMatching(
      new RegExp(`^${daemon.directory}/g/run/[\\da-z]{10}\\.outbox$`, 'u'),
    ),
    ATC_SESSION_ID: getRecord(spawned, 'session')['id'],
    ATC_SESSION_RECORD: join(daemon.directory, 'g', 'records', `${spawnedID}.json`),
    AUTO_MODE_SCOPE_FILE: join(daemon.directory, 'g', 'records', `${spawnedID}.scope.json`),
    ATC_SOCKET: expect.stringMatching(
      new RegExp(`^${daemon.directory}/g/run/[\\da-z]{10}\\.sock$`, 'u'),
    ),
    OTEL_RESOURCE_ATTRIBUTES: `atc.session.id=${spawnedID}`,
    LANG: 'C.UTF-8',
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    TERM: 'xterm-256color',
  });
});

test('it restores a cloud session that was mid-turn at a daemon restart and delivers its wake message after its imp refused the first try', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const id = getRecord(spawned, 'session')['id'];

  const turn = await daemon.client.sendRequest('session.message', { session: id, text: 'work' });
  const turnTap = await daemon.openClient();

  await turnTap.sendRequest('session.tap', { session: id });
  await turnTap.sendRequest('message.ack', { session: id, message: turn['message'] });

  ctx.port.setAcquireFailure(0, 'SERVICE_UNAVAILABLE');

  await daemon.restart();

  const client = await daemon.openClient();

  await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const listed = await client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: true, mode: 'pty' });
  });

  const wake = await client.sendRequest('session.message', { session: id, text: 'wake up' });
  const tap = await daemon.openClient();

  await tap.sendRequest('session.tap', { session: id });

  const acked = await tap.sendRequest('message.ack', { session: id, message: wake['message'] });

  expect(acked).toStrictEqual({ message: wake['message'], status: 'delivered' });

  expect(daemon.logs).toContain(
    `atc could not revive session ${String(id)} (imp ${ctx.port.collectImpNames()[0]} cannot be used: impd refused the lease (SERVICE_UNAVAILABLE)); trying again`,
  );
});

test('it revives a remote harness with only the variables atc sets, never the daemon environment', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'),
      cwd: daemon.directory,
      target: 'box',
      targetIdentity: ctx.boxIdentity,
    }),
  ]);

  updateEnv('ATC_TEST_DAEMON_CANARY', 'daemon-only');
  updateEnv('ATC_TEST_WORKSPACE_TOKEN', 'fixture-not-a-secret');
  updateEnv('OTEL_RESOURCE_ATTRIBUTES', 'service.namespace=lab');

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const request = await waitFor(() => {
    const [sent] = ctx.port.sessionRequests;

    invariant(sent?.kind === 'start', 'the restore has sent no start request yet');

    return sent;
  });

  expect<Readonly<Record<string, unknown>>>(request.env).toStrictEqual({
    ATC_BRIDGE: '1',
    ATC_OUTBOX: join(daemon.directory, 'g', 'run', '0f1e2d3c4b5a6978.outbox'),
    ATC_SESSION_ID: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0',
    ATC_SESSION_RECORD: join(
      daemon.directory,
      'g',
      'records',
      '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0.json',
    ),
    AUTO_MODE_SCOPE_FILE: join(
      daemon.directory,
      'g',
      'records',
      '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0.scope.json',
    ),
    ATC_SOCKET: join(daemon.directory, 'g', 'run', '0f1e2d3c4b5a6978.sock'),
    OTEL_RESOURCE_ATTRIBUTES: 'atc.session.id=0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0',
    LANG: 'C.UTF-8',
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    TERM: 'xterm-256color',
  });
});

test('it revives a slept session inside the same process by waking its imp', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });

  const pid = await waitFor(() => {
    const output = daemon.events
      .filter((event) => event.ev === 'SessionOutput')
      .map((event) => event.data)
      .join('');

    const match = /UP:(?<pid>\d+)/u.exec(output);

    invariant(match?.groups?.['pid'] !== undefined, 'the harness has not started');

    return match.groups['pid'];
  });

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.input', { session: id, data: 'again\r' });

  await waitFor(() => {
    expect(
      daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    ).toInclude(`GOT:again:${pid}`);
  });

  expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [
      {
        id,
        state: 'working',
        lifecycle: { desired: 'run', vm: 'awake', harness: 'running', attachment: 'attached' },
      },
    ],
  });
});

test('it leaves a session whose harness exited by itself restorable and gives its lease back', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const probe = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    probe.stop();
  });

  const hello = await probe.sendHello(daemon.build);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.input', { session: id, data: 'quit\r' });

  await waitFor(() => {
    expect(ctx.port.calls).toContain(`leases.release ${imp} atc-${String(hello['daemonID'])}`);
  });

  expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [
      {
        id,
        state: 'exited',
        lastMsg: 'process exited',
        lifecycle: { desired: 'run', vm: 'awake', harness: 'exited', attachment: 'detached' },
      },
    ],
  });

  expect(ctx.port.findState(String(imp))).toBe('running');
});

test('it lists a session as reattaching while its connection is lost and as attached once it resumes', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  await waitFor(() => {
    expect(ctx.port.getEnd(String(imp), request.session)).toBeGreaterThan(0);
  });

  ctx.port.stopConnection(String(imp), request.session, 1011);

  await waitFor(() => {
    expect(
      daemon.events
        .filter((event) => event.ev === 'SessionState')
        .map((event) => getRecord(getRecord(event, 'session'), 'lifecycle')['attachment']),
    ).toStrictEqual(['reattaching', 'attached']);
  });

  expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, state: 'working', alive: true }],
  });
});

test('it keeps a delivered message delivered when the connection to its imp session is lost for good', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  await waitFor(() => {
    expect(ctx.port.getEnd(String(imp), request.session)).toBeGreaterThan(0);
  });

  const tap = await daemon.openClient();
  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await tap.sendRequest('session.tap', { session: id });
  await tap.sendRequest('message.ack', { session: id, message: sent['message'] });

  ctx.port.setSessionDrops(10, 1011);
  ctx.port.stopConnection(String(imp), request.session, 1011);

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false });
  });

  const read = await daemon.client.sendRequest('message.get', { message: sent['message'] });

  expect(read['status']).toBe('delivered');
});

test('it lists an unconfirmed end for an imp session whose connection is lost for good', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  await waitFor(() => {
    expect(ctx.port.getEnd(String(imp), request.session)).toBeGreaterThan(0);
  });

  ctx.port.setSessionDrops(10, 1011);
  ctx.port.stopConnection(String(imp), request.session, 1011);

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false });
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(
    getRecords(listed, 'sessions').find((entry) => entry['id'] === id)?.['lifecycle'],
  ).toStrictEqual({
    desired: 'run',
    vm: 'awake',
    harness: 'exited',
    attachment: 'detached',
    endConfirmed: false,
  });
});

test('it lists a confirmed end for an imp session whose process exited', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.input', { session: id, data: 'quit\r' });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false, lastMsg: 'process exited' });
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(
    getRecords(listed, 'sessions').find((entry) => entry['id'] === id)?.['lifecycle'],
  ).toStrictEqual({
    desired: 'run',
    vm: 'awake',
    harness: 'exited',
    attachment: 'detached',
    endConfirmed: true,
  });
});

test('it marks a message unanswered when its tap acks it after the imp process exited', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const tap = await daemon.openClient();
  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await tap.sendRequest('session.tap', { session: id });
  await daemon.client.sendRequest('session.input', { session: id, data: 'quit\r' });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false, lastMsg: 'process exited' });
  });

  const acked = await tap.sendRequest('message.ack', { session: id, message: sent['message'] });

  expect(acked).toStrictEqual({ message: sent['message'], status: 'unanswered' });
});

test('it keeps a message delivered when its tap acks it after the connection to its imp session is lost for good', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  await waitFor(() => {
    expect(ctx.port.getEnd(String(imp), request.session)).toBeGreaterThan(0);
  });

  const tap = await daemon.openClient();
  const sent = await daemon.client.sendRequest('session.message', { session: id, text: 'hello' });

  await tap.sendRequest('session.tap', { session: id });

  ctx.port.setSessionDrops(10, 1011);
  ctx.port.stopConnection(String(imp), request.session, 1011);

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: false });
  });

  const acked = await tap.sendRequest('message.ack', { session: id, message: sent['message'] });

  expect(acked).toStrictEqual({ message: sent['message'], status: 'delivered' });
});

test('it keeps an imp session message delivered across a daemon restart beside a local session of the same agent session, then answers it', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    target: 'local',
  });

  const remote = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const remoteID = getRecord(remote, 'session')['id'];

  const tap = await daemon.openClient();

  const sent = await daemon.client.sendRequest('session.message', {
    session: remoteID,
    text: 'hi',
  });

  await tap.sendRequest('session.tap', { session: remoteID });
  await tap.sendRequest('message.ack', { session: remoteID, message: sent['message'] });
  await daemon.restart();

  const client = await daemon.openClient();
  const afterRestart = await client.sendRequest('message.get', { message: sent['message'] });

  await daemon.sendHookLines({
    atcId: remoteID,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer: 'done' },
  });

  await waitFor(async () => {
    const read = await client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('answered');
  });

  expect(afterRestart['status']).toBe('delivered');
});

test('it keeps an imp session message delivered across a daemon restart after a local spawn resumes its agent session, then answers it', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const remote = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const remoteID = getRecord(remote, 'session')['id'];

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    target: 'local',
  });

  const tap = await daemon.openClient();

  const sent = await daemon.client.sendRequest('session.message', {
    session: remoteID,
    text: 'hi',
  });

  await tap.sendRequest('session.tap', { session: remoteID });
  await tap.sendRequest('message.ack', { session: remoteID, message: sent['message'] });
  await daemon.restart();

  const client = await daemon.openClient();
  const afterRestart = await client.sendRequest('message.get', { message: sent['message'] });

  await daemon.sendHookLines({
    atcId: remoteID,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer: 'done' },
  });

  await waitFor(async () => {
    const read = await client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('answered');
  });

  expect(afterRestart['status']).toBe('delivered');
});

test('it marks a local session message unanswered across a daemon restart after an imp spawn resumes its agent session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const local = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    target: 'local',
  });

  const localID = getRecord(local, 'session')['id'];

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const tap = await daemon.openClient();
  const sent = await daemon.client.sendRequest('session.message', { session: localID, text: 'hi' });

  await tap.sendRequest('session.tap', { session: localID });
  await tap.sendRequest('message.ack', { session: localID, message: sent['message'] });
  await daemon.restart();

  const client = await daemon.openClient();
  const afterRestart = await client.sendRequest('message.get', { message: sent['message'] });

  expect(afterRestart['status']).toBe('unanswered');
});

test('it restores an imp session after a daemon restart when a local spawn resumed its agent session first', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const remote = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const remoteID = getRecord(remote, 'session')['id'];

  await daemon.restart();

  const client = await daemon.openClient();

  await client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
    target: 'local',
  });

  await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const listed = await client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id: remoteID, alive: true, mode: 'pty' });
  });
});

test('it lists a session whose imp another owner put to sleep as asleep', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(
      daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    ).toInclude('UP:');
  });

  ctx.port.suspendWithForce(String(imp));

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({
      sessions: [
        {
          id,
          state: 'exited',
          lastMsg: 'asleep',
          lifecycle: { vm: 'asleep', harness: 'suspended', attachment: 'detached' },
        },
      ],
    });
  });
});

test('it restores a session whose imp another owner put to sleep as suspended after a daemon restart', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const id = getRecord(spawned, 'session')['id'];
  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(
      daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    ).toInclude('UP:');
  });

  ctx.port.suspendWithForce(String(imp));

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({ sessions: [{ id, lastMsg: 'asleep' }] });
  });

  await daemon.restart();

  const client = await daemon.openClient();

  await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const listed = await client.sendRequest('session.list');

  expect(listed).toMatchObject({
    sessions: [
      {
        id,
        state: 'exited',
        lastMsg: 'asleep',
        lifecycle: { desired: 'run', vm: 'asleep', harness: 'suspended', attachment: 'detached' },
      },
    ],
  });
});

test('it revives a session whose imp another owner put to sleep in the same process', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });

  const pid = await waitFor(() => {
    const match = /UP:(?<pid>\d+)/u.exec(
      daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    );

    invariant(match?.groups?.['pid'] !== undefined, 'the harness has not started');

    return match.groups['pid'];
  });

  ctx.port.suspendWithForce(String(imp));

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({ sessions: [{ id, lastMsg: 'asleep' }] });
  });

  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.attach', { session: id, cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.input', { session: id, data: 'again\r' });

  await waitFor(() => {
    expect(
      daemon.events
        .filter((event) => event.ev === 'SessionOutput')
        .map((event) => event.data)
        .join(''),
    ).toInclude(`GOT:again:${pid}`);
  });
});

test('it gives its lease back when a session it revived from sleep exits', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const probe = createDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    probe.stop();
  });

  const hello = await probe.sendHello(daemon.build);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  const [imp] = ctx.port.collectImpNames();

  await daemon.client.sendRequest('session.input', { session: id, data: 'quit\r' });

  await waitFor(() => {
    expect(
      ctx.port.calls.filter(
        (call) => call === `leases.release ${imp} atc-${String(hello['daemonID'])}`,
      ),
    ).toHaveLength(2);
  });
});

test('it revives a session that woke its imp even when a sibling on that imp cannot revive', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const parent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-parent',
  });

  const parentID = getRecord(parent, 'session')['id'];

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-child',
    parent: parentID,
  });

  const childID = getRecord(child, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: parentID });

  ctx.port.setAcquireFailure(1, 'SERVICE_UNAVAILABLE');

  await daemon.client.sendRequest('session.adopt', { session: parentID, cols: 80, rows: 24 });

  expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [
      { id: parentID, state: 'working' },
      { id: childID, state: 'exited', lastMsg: 'asleep' },
    ],
  });
});

test('it places a read-only copy of the session record inside the imp before the harness starts', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const path = join(daemon.directory, 'g', 'records', `${id}.json`);
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  expect(request.env['ATC_SESSION_RECORD']).toBe(path);
  expect(statSync(path).mode & 0o777).toBe(0o444);

  const copy = await readJSONRecord(Bun.file(path));

  expect(copy).toStrictEqual({
    format: 'atc.session-record',
    version: 1,
    session: id,
    daemonID: expect.any(String),
    target: 'box',
    revision: 1,
    updatedAt: expect.any(String),
    name: basename(daemon.directory),
    transcriptPath: null,
    spawner: null,
    scratch: null,
    scope: {
      workspace: { path: daemon.directory, branch: null, repoURL: null, sha: null },
      worktrees: [],
      branches: [],
      pullRequests: [],
    },
  });
});

test('it places the copy among the imp’s read-only files when the imp’s agent keeps them', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  ctx.port.readOnlyFilesDir = join(daemon.directory, 'ro');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const name = getOnlyImpName(ctx.port);
  const path = join(daemon.directory, 'ro', name, 'atc', 'records', `${id}.json`);
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  const copy = await readJSONRecord(Bun.file(path));

  expect(request.env['ATC_SESSION_RECORD']).toBe(path);
  expect(copy).toMatchObject({ format: 'atc.session-record', session: id, revision: 1 });
  expect(ctx.port.calls).toContain(`files.write ${name} atc/records/${id}.json`);
  expect(existsSync(join(daemon.directory, 'g', 'records', `${id}.json`))).toBeFalse();
});

test('it replaces the read-only copy when a caller adds to the scope', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const fixture = await createGitFixture({ prefix: 'atc-daemon-imp-record-' });

  ctx.port.readOnlyFilesDir = join(daemon.directory, 'ro');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: fixture.work,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const added = await daemon.client.sendRequest('session.scope.add', {
    session: id,
    scope: { branches: [{ name: 'main' }] },
  });

  const record = getRecord(added, 'record');

  const path = join(
    daemon.directory,
    'ro',
    getOnlyImpName(ctx.port),
    'atc',
    'records',
    `${id}.json`,
  );

  const copy = await readJSONRecord(Bun.file(path));

  expect(record['revision']).toBe(2);
  expect(copy).toStrictEqual(record);
});

test('it keeps the guest-folder copy current for a harness restored after the imp’s agent gained read-only files', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const fixture = await createGitFixture({ prefix: 'atc-daemon-imp-record-' });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: fixture.work,
    cols: 80,
    rows: 24,
    resume: 'agent-session-1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  ctx.port.readOnlyFilesDir = join(daemon.directory, 'ro');

  await daemon.restart();

  const client = await daemon.openClient();

  await client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(async () => {
    const listed = await client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, alive: true, mode: 'pty' });
  });

  const added = await client.sendRequest('session.scope.add', {
    session: id,
    scope: { branches: [{ name: 'main' }] },
  });

  const record = getRecord(added, 'record');
  const guestPath = join(daemon.directory, 'g', 'records', `${id}.json`);

  const protectedPath = join(
    daemon.directory,
    'ro',
    getOnlyImpName(ctx.port),
    'atc',
    'records',
    `${id}.json`,
  );

  const guestCopy = await readJSONRecord(Bun.file(guestPath));
  const protectedCopy = await readJSONRecord(Bun.file(protectedPath));

  expect(record['revision']).toBe(2);
  expect(guestCopy).toStrictEqual(record);
  expect(statSync(guestPath).mode & 0o777).toBe(0o444);
  expect(protectedCopy).toStrictEqual(record);
});

test('it places the copy in the guest folder when the imp’s agent is from before read-only files', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const path = join(daemon.directory, 'g', 'records', `${id}.json`);
  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'the spawn sent no start request');

  expect(request.env['ATC_SESSION_RECORD']).toBe(path);
  expect(statSync(path).mode & 0o777).toBe(0o444);
});

test('it rewrites the copy inside the imp when a caller adds to the scope', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const fixture = await createGitFixture({ prefix: 'atc-daemon-imp-record-' });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: fixture.work,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const added = await daemon.client.sendRequest('session.scope.add', {
    session: id,
    scope: { branches: [{ name: 'main' }] },
  });

  const record = getRecord(added, 'record');
  const path = join(daemon.directory, 'g', 'records', `${id}.json`);

  expect(record['revision']).toBe(2);

  const copy = await readJSONRecord(Bun.file(path));

  expect(copy).toStrictEqual(record);
  expect(statSync(path).mode & 0o777).toBe(0o444);
});

test('it rebinds the host of a session whose restore was refused for a changed auth selection', async () => {
  const ctx = setupTest();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await ctx.startProviderDaemon({
    options: (paths) => ({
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
        ctx.createImpTarget(paths.directory, 'box', join(paths.directory, 'g'), {
          rebindChangedAuth: false,
        }),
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
    cwd: daemon.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const caller = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  const rebound = await runTool(
    createTestFleetClient(caller),
    'atc_session_auth_rebind',
    { session: id },
    { callerSessionID: null },
  );

  const grants = await ctx.port.readGrants(imp);

  expect(rebound.structured).toStrictEqual({ revision: 2, restartPending: [id] });
  expect(grants).toIncludeSameMembers(['glm', 'judge']);
});

test('it adopts a session whose restore was refused once its host is rebound', async () => {
  const ctx = setupTest();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await ctx.startProviderDaemon({
    options: (paths) => ({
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
        ctx.createImpTarget(paths.directory, 'box', join(paths.directory, 'g'), {
          rebindChangedAuth: false,
        }),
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
    cwd: daemon.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const caller = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  await runTool(
    createTestFleetClient(caller),
    'atc_session_auth_rebind',
    { session: id },
    { callerSessionID: null },
  );

  const adopted = await runTool(
    createTestFleetClient(caller),
    'atc_session_adopt',
    { session: id },
    { callerSessionID: null },
  );

  const got = await daemon.client.sendRequest('session.get', { session: id });

  expect(adopted.structured).toStrictEqual({ adopted: true });
  expect(getRecord(got, 'session')).toMatchObject({ mode: 'pty', alive: true });
});

test('it refuses a rebind from a remote client acting as a principal and binds nothing', async () => {
  const ctx = setupTest();
  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await ctx.startProviderDaemon({
    options: (paths) => ({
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
        ctx.createImpTarget(paths.directory, 'box', join(paths.directory, 'g'), {
          rebindChangedAuth: false,
        }),
      ],
      defaultTarget: 'box',

      principals: new Map([['ops', ['box']]]),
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
    cwd: daemon.directory,
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const imp = getOnlyImpName(ctx.port);

  judgeSelected = true;

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const owner = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => owner.stop());

  const rebound = runTool(
    createTestFleetClient(owner, { id: 'ops', name: 'ops-console' }),
    'atc_session_auth_rebind',
    { session: id },
    { callerSessionID: null },
  );

  await Promise.allSettled([rebound]);

  const grants = await ctx.port.readGrants(imp);

  expect(rebound).rejects.toMatchObject({ code: 'unauthorized' });
  expect(grants).toStrictEqual(['glm']);
});

test('it has a gateway rule for every id in a session.get answer of a session with a host', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    target: 'box',
  });

  const got = await daemon.client.sendRequest('session.get', {
    session: getRecord(spawned, 'session')['id'],
  });

  const host = getRecord(getRecord(got, 'session'), 'host');

  expect(host['id']).toMatch(/^[\da-f]{8}-/u);
  expect(collectUnruledIDPaths(got, ID_RULES['session.get'] ?? new Map())).toStrictEqual([]);
});

test("it runs a pi turn on an imp target against the store on the daemon's machine", async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [
      { tool: 'bash', args: { command: 'echo written >> notes.txt' } },
      { text: 'The notes are written.' },
    ],
  });

  const session = await ctx.spawn('Write the notes.');
  const end = await ctx.readTurn(session, 1);

  expect({
    end,
    notes: readFileSync(join(ctx.daemon.directory, 'notes.txt'), 'utf8'),
    store: existsSync(ctx.getStoreFile(session)),
  }).toStrictEqual({
    end: expect.objectContaining({ kind: 'result', result: 'The notes are written.' }),
    notes: 'written\n',
    store: true,
  });
});

test("it refuses a stale turn's storage hello on an imp's session bridge with stale_turn", async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ text: 'The notes are written.' }],
    2: [{ hang: true }],
  });

  const session = await ctx.spawn('Write the notes.');

  await ctx.readTurn(session, 1);
  await ctx.submit(session, 'Count the notes.');
  await ctx.waitForHang(2);

  const lines: string[] = [];

  const socket = await openBridgeLineSocket(ctx.getBridgeSocket(session), (line) => {
    lines.push(line);
  });

  socket.writeLine(
    JSON.stringify({
      kind: 'pi-storage',
      session,
      turn: 1,
      token: 'an-old-token',
      piDurable: PI_DURABLE_VERSION,
    }),
  );

  await socket.closed;

  expect(lines.map((line): unknown => JSON.parse(line))).toStrictEqual([
    { kind: 'pi-storage-refused', reason: 'stale_turn' },
  ]);
});

test('it carries on a pi conversation on an imp target after the imp cold-boots', async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ tool: 'bash', args: { command: 'echo written >> notes.txt' } }, { exit: 1 }],
    2: [{ text: 'The notes are written.' }, { text: 'The notes hold one line.' }],
  });

  const session = await ctx.spawn('Write the notes.');

  await ctx.readTurn(session, 1);

  const conversation = await ctx.readConversation(session);

  ctx.port.bootImpCold(getOnlyImpName(ctx.port), 'watchdog');
  ctx.clearGuest();

  await ctx.submit(session, 'Count the lines of the notes.');

  const next = await ctx.readTurn(session, 2);

  expect({ next, conversation: await ctx.readConversation(session) }).toStrictEqual({
    next: expect.objectContaining({ kind: 'result', result: 'The notes hold one line.' }),
    conversation,
  });
});

test('it carries on a pi conversation on a new imp after the old one is destroyed', async () => {
  const ctx = await setupTest().startPiDaemon({
    1: [{ tool: 'bash', args: { command: 'echo written >> notes.txt' } }, { exit: 1 }],
    2: [{ text: 'The notes are written.' }, { text: 'The notes hold one line.' }],
  });

  const session = await ctx.spawn('Write the notes.');

  await ctx.readTurn(session, 1);

  const conversation = await ctx.readConversation(session);

  await ctx.port.destroyImp(getOnlyImpName(ctx.port));

  ctx.clearGuest();

  await ctx.submit(session, 'Count the lines of the notes.');

  const next = await ctx.readTurn(session, 2);

  expect({
    next,
    conversation: await ctx.readConversation(session),
    created: ctx.port.calls.filter((call) => call.startsWith('imps.create ')).length,
  }).toStrictEqual({
    next: expect.objectContaining({ kind: 'result', result: 'The notes hold one line.' }),
    conversation,
    created: 2,
  });
});

test("it runs a pi turn on an imp target under the broker's credential for the entry's auth profile", async () => {
  const ctx = await setupTest().startPiDaemon(
    { 1: [{ text: 'The notes are written.' }] },
    { auth: { profiles: ['claude'], placeholderEnv: {} } },
  );

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude'],
  });

  ctx.port.createSecret('claude', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  const session = await ctx.spawn('Write the notes.');
  const end = await ctx.readTurn(session, 1);

  expect({
    end,
    credential: ctx.readHostCredential(),
    grants: await ctx.port.readGrants(getOnlyImpName(ctx.port)),
  }).toStrictEqual({
    end: expect.objectContaining({ kind: 'result', result: 'The notes are written.' }),
    credential: 'sk-ant-oat01-broker-placeholder',
    grants: ['claude'],
  });
});

test("it carries on a pi conversation under the broker's credential after the imp cold-boots", async () => {
  const ctx = await setupTest().startPiDaemon(
    {
      1: [{ tool: 'bash', args: { command: 'echo written >> notes.txt' } }, { exit: 1 }],
      2: [{ text: 'The notes are written.' }, { text: 'The notes hold one line.' }],
    },
    { auth: { profiles: ['claude'], placeholderEnv: {} } },
  );

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude'],
  });

  ctx.port.createSecret('claude', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  const session = await ctx.spawn('Write the notes.');

  await ctx.readTurn(session, 1);

  const conversation = await ctx.readConversation(session);

  ctx.port.bootImpCold(getOnlyImpName(ctx.port), 'watchdog');
  ctx.clearGuest();

  await ctx.submit(session, 'Count the lines of the notes.');

  const next = await ctx.readTurn(session, 2);

  expect({
    next,
    conversation: await ctx.readConversation(session),
    credential: ctx.readHostCredential(),
  }).toStrictEqual({
    next: expect.objectContaining({ kind: 'result', result: 'The notes hold one line.' }),
    conversation,
    credential: 'sk-ant-oat01-broker-placeholder',
  });
});
