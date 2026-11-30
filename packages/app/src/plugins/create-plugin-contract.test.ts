import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseConfig } from '@atc/config';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { readJSONRecord } from '@atc/core/test-utils/read-json-record';
import { buildGuestSessionDirectory } from '@atc/daemon';
import { buildMockExecutionTarget } from '@atc/daemon/test-utils/build-mock-execution-target';
import { createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { createStubDirProvider } from '@atc/execution-local/test-utils/create-stub-dir-provider';
import { buildGuestSettingsPath, createGatewayAdapter } from '@atc/harness-claude';
import { createStubBrokeredClaude } from '@atc/harness-claude/test-utils/create-stub-brokered-claude';
import { createStubRecordingClaude } from '@atc/harness-claude/test-utils/create-stub-recording-claude';
import { getGatewayConfig } from '@atc/harness-claude/test-utils/get-gateway-config';
import { definePlugin } from '@atc/plugin-api';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { buildGitSource } from '@atc/source-git';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { createHostServices } from '../daemon/create-host-services';
import { createStubGuestCLIs } from '../test-utils/create-stub-guest-clis';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createPluginContract } from './create-plugin-contract';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-agent-env-');
  const clis = createStubGuestCLIs(join(temporaryDirectory.path, 'bin'));
  const port = createStubImpPort();
  const local = createStubDirProvider();
  const guestDir = join(temporaryDirectory.path, 'g');

  const startDaemon = (
    agents: Readonly<Record<string, unknown>>,
    sessionEnv: Readonly<Record<string, string>> = {},
  ) =>
    startTestDaemon({
      prefix: 'atc-agent-env-daemon-',
      options: (paths) => ({
        adapters: buildAgentAdapters(
          parseConfig(SHIPPED_HARNESS_PLUGINS, { agents }),
          buildMockHostServices(),
          null,
          {
            stateDir: join(paths.directory, 'state'),
            homeDir: join(paths.directory, 'home'),
            bridgeTarget: join(paths.directory, 'atc-bridge'),
          },
        ),
        targets: [
          buildMockExecutionTarget({
            id: 'desk',
            kind: local.kind,
            identity: 'test:desk',
            provider: local,
          }),
          {
            id: 'box',
            kind: 'imp',
            options: {},
            identity: 'imp:test',
            provider: createImpProvider(
              port,
              { guestDir, guestATC: clis.atc, sessionEnv },
              {
                reconnectDelaysMs: [0, 0, 0],
                atcBinary: null,
                version: createHostServices().version,
              },
            ),
          },
        ],
        defaultTarget: 'desk',
      }),
    });

  return { clis, port, local, guestDir, startDaemon };
}

test('it passes the parsed slice, the host, and the context to the factory', () => {
  const host = buildMockHostServices();
  const context = { authProfiles: new Map() };
  const seen: unknown[] = [];

  createPluginContract({
    plugin: definePlugin({
      kind: 'source',
      id: 'probe',
      configFields: ['count'],
      configSchema: () => z.object({ count: z.coerce.number() }),
      create: (config, created, given) => {
        seen.push(config, created, given);

        return buildGitSource('git');
      },
    }),
    raw: { count: '3' },
    entryID: 'probe',
    host,
    context,
  });

  expect(seen).toStrictEqual([{ count: 3 }, host, context]);
});

test('it throws for a slice the plugin schema refuses', () => {
  expect(() =>
    createPluginContract({
      plugin: definePlugin({
        kind: 'source',
        id: 'probe',
        configFields: [],
        configSchema: () => z.object({ count: z.number() }),
        create: () => buildGitSource('git'),
      }),
      raw: {},
      entryID: 'probe',
      host: buildMockHostServices(),
      context: { authProfiles: new Map() },
    }),
  ).toThrow();
});

test.each(['codex', 'grok'])("it gives a local %s session the entry's env", async (agent) => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    [agent]: { bin: ctx.clis.claude, env: { NOTES_VAULT: 'desk/notes-key' } },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent,
    target: 'desk',
  });

  const [harness] = ctx.local.harnesses;

  expect(harness?.env['NOTES_VAULT']).toBe('desk/notes-key');
});

test("it gives a local Claude session the entry's env and settings env in its settings file", async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    claude: {
      bin: ctx.clis.claude,
      env: { NOTES_VAULT: 'desk/notes-key' },
      settings: { env: { NOTES_REGION: 'eu' } },
    },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    target: 'desk',
  });

  const [harness] = ctx.local.harnesses;
  const flag = harness?.args.indexOf('--settings') ?? -1;
  const settingsPath = harness?.args[flag + 1];

  invariant(flag >= 0 && settingsPath !== undefined, 'the harness took no --settings file');

  const settings = await readJSONRecord(Bun.file(settingsPath));

  expect(getRecord(settings, 'env')).toStrictEqual({
    NOTES_REGION: 'eu',
    NOTES_VAULT: 'desk/notes-key',
  });
});

test.each(['codex', 'grok'])("it gives a remote %s session the entry's env", async (agent) => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    [agent]: { bin: ctx.clis.claude, env: { NOTES_VAULT: 'desk/notes-key' } },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent,
    target: 'box',
  });

  const [request] = ctx.port.sessionRequests;

  invariant(request?.kind === 'start', 'expected the harness start request');

  expect(request.env['NOTES_VAULT']).toBe('desk/notes-key');
});

test.each(['codex', 'grok'])(
  "it gives a remote %s session the target's sessionEnv value for a key the entry's env also sets",
  async (agent) => {
    const ctx = setupTest();

    const daemon = await ctx.startDaemon(
      { [agent]: { bin: ctx.clis.claude, env: { NOTES_VAULT: 'desk/notes-key' } } },
      { NOTES_VAULT: 'box/notes-key' },
    );

    await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      agent,
      target: 'box',
    });

    const [request] = ctx.port.sessionRequests;

    invariant(request?.kind === 'start', 'expected the harness start request');

    expect(request.env['NOTES_VAULT']).toBe('box/notes-key');
  },
);

test("it gives a remote Claude session the entry's env and settings env in its settings file", async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon({
    claude: {
      bin: ctx.clis.claude,
      env: { NOTES_VAULT: 'desk/notes-key' },
      settings: { env: { NOTES_REGION: 'eu' } },
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    target: 'box',
  });

  const directory = buildGuestSessionDirectory(
    ctx.guestDir,
    String(getRecord(spawned, 'session')['id']),
  );

  const settings = await readJSONRecord(Bun.file(buildGuestSettingsPath(directory)));

  expect(getRecord(settings, 'env')).toStrictEqual(
    expect.objectContaining({ NOTES_REGION: 'eu', NOTES_VAULT: 'desk/notes-key' }),
  );
});

// Bun 1.4.2's skipIf takes a boolean and has no in-body skip, so the probe runs when the file loads.
const isBrokered = await fetch('https://api.github.com/user', {
  signal: AbortSignal.timeout(10_000),
}).then(
  (response) => response.ok,
  () => false,
);

test.skipIf(!isBrokered)(
  'it gives a session on an imp a placeholder that the session sends to a brokered host, which accepts it',
  async () => {
    const temporaryDirectory = createTempDir('atc-brokered-placeholder-');
    const port = createStubImpPort();

    const fakeClaude = createStubBrokeredClaude(
      temporaryDirectory.path,
      'https://api.github.com/user',
    );

    const guestATC = createStubBin(temporaryDirectory.path, 'atc', {
      script: '#!/bin/sh\necho 1.0.0\n',
    }).path;

    const provider = createImpProvider(
      port,
      { guestDir: join(temporaryDirectory.path, 'g'), guestATC },
      { atcBinary: null, version: '1.0.0' },
    );

    registerTestCleanup(() => {
      provider.dispose();
    });

    const ctx = {
      directory: temporaryDirectory.path,
      port,
      fakeClaude,
      targets: [{ id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider }],
    };

    ctx.port.setIdentity({
      kind: 'token',
      name: 'atc-runtime',
      scope: 'manage',
      imps: ['atc-*'],
      grantable: ['gh-api'],
    });

    ctx.port.createSecret('gh-api', 'custom', [
      { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
    ]);

    const daemon = await startTestDaemon({
      options: () => ({
        adapters: buildAgentAdapters(
          parseConfig(SHIPPED_HARNESS_PLUGINS, {
            authProfiles: {
              'gh-api': {
                secret: 'gh-api',
                host: 'api.github.com',
                header: 'authorization',
                scheme: 'bearer',
              },
            },
            agents: {
              hub: {
                kind: 'claude',
                bin: ctx.fakeClaude,
                baseURL: 'https://api.github.com',
                auth: {
                  profiles: ['gh-api'],
                  placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
                },
              },
            },
          }),
          buildMockHostServices(),
        ),
        targets: ctx.targets,
        defaultTarget: 'box',
      }),
    });

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      agent: 'hub',
      target: 'box',
    });

    const id = String(getRecord(spawned, 'session')['id']);
    const settingsFile = join(ctx.directory, 'g', 'sessions', id, 'auth-r1', 'settings.json');

    await waitFor(() => {
      expect(existsSync(join(ctx.directory, 'brokered-status'))).toBeTrue();
    });

    const settings: unknown = JSON.parse(readFileSync(settingsFile, 'utf8'));

    expect(settings).toHaveProperty('env.ANTHROPIC_AUTH_TOKEN', 'broker-placeholder');
    expect(readFileSync(join(ctx.directory, 'brokered-status'), 'utf8')).toBe('200');
  },
);

test('it trusts a sub-session in the clone root its parent trusts', async () => {
  const temporaryDirectory = createTempDir('atc-sub-session-trust-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

  const guestATC = createStubBin(temporaryDirectory.path, 'atc', {
    script: '#!/bin/sh\necho 1.0.0\n',
  }).path;

  const guestDir = join(temporaryDirectory.path, 'guest');
  const otherGuestDir = join(temporaryDirectory.path, 'other-guest');

  const box = createImpProvider(
    port,
    { guestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    box.dispose();
  });

  const otherBox = createImpProvider(
    port,
    { guestDir: otherGuestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    otherBox.dispose();
  });

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          glm: {
            kind: 'claude',
            bin: fakeClaude,
            baseURL: 'https://api.z.ai/api/anthropic',
            auth: {
              profiles: ['glm'],
              placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
            },
          },
        },
      });

      return {
        adapters: [
          createGatewayAdapter(getGatewayConfig(agents, 'glm'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: box },
          { id: 'other', kind: 'imp', options: {}, identity: 'imp:other', provider: otherBox },
        ],
      };
    },
  });

  const ctx = await {
    directory: temporaryDirectory.path,
    guestDir,
    otherGuestDir,
    port,
    daemon,
  };

  const git = await createGitFixture({ prefix: 'atc-sub-session-trust-git-' });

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

  const root = join(ctx.directory, 'clone');

  const parent = await ctx.daemon.client.sendRequest('session.spawn', {
    trustClonedWorkspace: true,
    cwd: root,
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: git.work },
  });

  const child = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: root,
    agent: 'glm',
    target: 'box',
    parent: String(getRecord(parent, 'session')['id']),
  });

  const config = join(
    ctx.guestDir,
    'sessions',
    String(getRecord(child, 'session')['id']),
    'claude-config',
    '.claude.json',
  );

  await waitFor(() => {
    expect(existsSync(config)).toBeTrue();
  });

  expect(JSON.parse(readFileSync(config, 'utf8'))).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: {
      [join(dirname(config), '..', 'scratch')]: { hasTrustDialogAccepted: true },
      [root]: { hasTrustDialogAccepted: true, enableAllProjectMcpServers: true },
    },
  });
});

test('it leaves a sub-session untrusted in a folder its parent does not trust', async () => {
  const temporaryDirectory = createTempDir('atc-sub-session-trust-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

  const guestATC = createStubBin(temporaryDirectory.path, 'atc', {
    script: '#!/bin/sh\necho 1.0.0\n',
  }).path;

  const guestDir = join(temporaryDirectory.path, 'guest');
  const otherGuestDir = join(temporaryDirectory.path, 'other-guest');

  const box = createImpProvider(
    port,
    { guestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    box.dispose();
  });

  const otherBox = createImpProvider(
    port,
    { guestDir: otherGuestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    otherBox.dispose();
  });

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          glm: {
            kind: 'claude',
            bin: fakeClaude,
            baseURL: 'https://api.z.ai/api/anthropic',
            auth: {
              profiles: ['glm'],
              placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
            },
          },
        },
      });

      return {
        adapters: [
          createGatewayAdapter(getGatewayConfig(agents, 'glm'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: box },
          { id: 'other', kind: 'imp', options: {}, identity: 'imp:other', provider: otherBox },
        ],
      };
    },
  });

  const ctx = await {
    directory: temporaryDirectory.path,
    guestDir,
    otherGuestDir,
    port,
    daemon,
  };

  const git = await createGitFixture({ prefix: 'atc-sub-session-trust-git-' });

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

  const parent = await ctx.daemon.client.sendRequest('session.spawn', {
    trustClonedWorkspace: true,
    cwd: join(ctx.directory, 'clone'),
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: git.work },
  });

  const child = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: git.work,
    agent: 'glm',
    target: 'box',
    parent: String(getRecord(parent, 'session')['id']),
  });

  const config = join(
    ctx.guestDir,
    'sessions',
    String(getRecord(child, 'session')['id']),
    'claude-config',
    '.claude.json',
  );

  await waitFor(() => {
    expect(existsSync(config)).toBeTrue();
  });

  expect(JSON.parse(readFileSync(config, 'utf8'))).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: { [join(dirname(config), '..', 'scratch')]: { hasTrustDialogAccepted: true } },
  });
});

test('it leaves a sub-session untrusted in the clone of a parent that took no trust', async () => {
  const temporaryDirectory = createTempDir('atc-sub-session-trust-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

  const guestATC = createStubBin(temporaryDirectory.path, 'atc', {
    script: '#!/bin/sh\necho 1.0.0\n',
  }).path;

  const guestDir = join(temporaryDirectory.path, 'guest');
  const otherGuestDir = join(temporaryDirectory.path, 'other-guest');

  const box = createImpProvider(
    port,
    { guestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    box.dispose();
  });

  const otherBox = createImpProvider(
    port,
    { guestDir: otherGuestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    otherBox.dispose();
  });

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          glm: {
            kind: 'claude',
            bin: fakeClaude,
            baseURL: 'https://api.z.ai/api/anthropic',
            auth: {
              profiles: ['glm'],
              placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
            },
          },
        },
      });

      return {
        adapters: [
          createGatewayAdapter(getGatewayConfig(agents, 'glm'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: box },
          { id: 'other', kind: 'imp', options: {}, identity: 'imp:other', provider: otherBox },
        ],
      };
    },
  });

  const ctx = await {
    directory: temporaryDirectory.path,
    guestDir,
    otherGuestDir,
    port,
    daemon,
  };

  const git = await createGitFixture({ prefix: 'atc-sub-session-trust-git-' });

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

  const root = join(ctx.directory, 'clone');

  const parent = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: root,
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: git.work },
  });

  const child = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: root,
    agent: 'glm',
    target: 'box',
    parent: String(getRecord(parent, 'session')['id']),
  });

  const config = join(
    ctx.guestDir,
    'sessions',
    String(getRecord(child, 'session')['id']),
    'claude-config',
    '.claude.json',
  );

  await waitFor(() => {
    expect(existsSync(config)).toBeTrue();
  });

  expect(JSON.parse(readFileSync(config, 'utf8'))).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: { [join(dirname(config), '..', 'scratch')]: { hasTrustDialogAccepted: true } },
  });
});

test('it leaves a sub-session untrusted on another target at its parent trusted path', async () => {
  const temporaryDirectory = createTempDir('atc-sub-session-trust-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

  const guestATC = createStubBin(temporaryDirectory.path, 'atc', {
    script: '#!/bin/sh\necho 1.0.0\n',
  }).path;

  const guestDir = join(temporaryDirectory.path, 'guest');
  const otherGuestDir = join(temporaryDirectory.path, 'other-guest');

  const box = createImpProvider(
    port,
    { guestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    box.dispose();
  });

  const otherBox = createImpProvider(
    port,
    { guestDir: otherGuestDir, guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    otherBox.dispose();
  });

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          glm: {
            kind: 'claude',
            bin: fakeClaude,
            baseURL: 'https://api.z.ai/api/anthropic',
            auth: {
              profiles: ['glm'],
              placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
            },
          },
        },
      });

      return {
        adapters: [
          createGatewayAdapter(getGatewayConfig(agents, 'glm'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: box },
          { id: 'other', kind: 'imp', options: {}, identity: 'imp:other', provider: otherBox },
        ],
      };
    },
  });

  const ctx = await {
    directory: temporaryDirectory.path,
    guestDir,
    otherGuestDir,
    port,
    daemon,
  };

  const git = await createGitFixture({ prefix: 'atc-sub-session-trust-git-' });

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

  const root = join(ctx.directory, 'clone');

  const parent = await ctx.daemon.client.sendRequest('session.spawn', {
    trustClonedWorkspace: true,
    cwd: root,
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: git.work },
  });

  const child = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: root,
    agent: 'glm',
    target: 'other',
    parent: String(getRecord(parent, 'session')['id']),
  });

  const config = join(
    ctx.otherGuestDir,
    'sessions',
    String(getRecord(child, 'session')['id']),
    'claude-config',
    '.claude.json',
  );

  await waitFor(() => {
    expect(existsSync(config)).toBeTrue();
  });

  expect(JSON.parse(readFileSync(config, 'utf8'))).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: { [join(dirname(config), '..', 'scratch')]: { hasTrustDialogAccepted: true } },
  });
});
