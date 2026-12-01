import { expect, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildExecutionTargets } from '@atc/daemon';
import { IMP_PLUGIN, createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { LOCAL_PTY_PLUGIN, createLocalPTYProvider } from '@atc/execution-local';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { createStubEchoClaude } from '@atc/harness-claude/test-utils/create-stub-echo-claude';
import { getHostCredentials } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { AtcError } from '@atcx/contract/light';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createShippedExecutionProvider } from './create-shipped-execution-provider';
import { loadExecutionPlugins } from './load-execution-plugins';

function setupTest() {
  const port = createStubImpPort();

  return { port };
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
          ...['box', 'other'].map((id) => ({
            id,
            kind: 'imp',
            options: { image: id },
            identity: `imp:${id}`,
            provider: createImpProvider(
              ctx.port,
              { guestDir: join(paths.directory, id) },
              { version: '1.0.0' },
            ),
          })),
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
          ...['box', 'other'].map((id) => ({
            id,
            kind: 'imp',
            options: { image: id },
            identity: `imp:${id}`,
            provider: createImpProvider(
              ctx.port,
              { guestDir: join(paths.directory, id) },
              { version: '1.0.0' },
            ),
          })),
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
          ...['box', 'other'].map((id) => ({
            id,
            kind: 'imp',
            options: { image: id },
            identity: `imp:${id}`,
            provider: createImpProvider(
              ctx.port,
              { guestDir: join(paths.directory, id) },
              { version: '1.0.0' },
            ),
          })),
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
          ...['box', 'other'].map((id) => ({
            id,
            kind: 'imp',
            options: { image: id },
            identity: `imp:${id}`,
            provider: createImpProvider(
              ctx.port,
              { guestDir: join(paths.directory, id) },
              { version: '1.0.0' },
            ),
          })),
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
          ...['box', 'other'].map((id) => ({
            id,
            kind: 'imp',
            options: { image: id },
            identity: `imp:${id}`,
            provider: createImpProvider(
              ctx.port,
              { guestDir: join(paths.directory, id) },
              { version: '1.0.0' },
            ),
          })),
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
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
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
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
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
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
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
  const provider = createStubExecutionProvider({
    kind: 'no-spawn',
    capabilities: { spawn: false },
  });

  const daemon = await startTestDaemon({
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
  const provider = createStubExecutionProvider({
    kind: 'no-input',
    capabilities: { input: false },
  });

  const daemon = await startTestDaemon({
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
  const provider = createStubExecutionProvider({ kind: 'no-kill', capabilities: { kill: false } });

  const daemon = await startTestDaemon({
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
  const provider = createStubExecutionProvider({
    kind: 'no-attach',
    capabilities: { attach: false },
  });

  const daemon = await startTestDaemon({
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
  const provider = createStubExecutionProvider({
    kind: 'no-resize',
    capabilities: { resize: false },
  });

  const daemon = await startTestDaemon({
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
  const provider = createStubExecutionProvider({
    kind: 'sleepy',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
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
  const provider = createStubExecutionProvider({
    kind: 'sleepy',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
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

  const daemon = await startTestDaemon({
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
