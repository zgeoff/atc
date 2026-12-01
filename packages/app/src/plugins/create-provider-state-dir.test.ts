import { expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseConfig } from '@atc/config';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildStubBrokeredAgentAdapter } from '@atc/daemon/test-utils/build-stub-brokered-agent-adapter';
import { createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { getOnlyImpName } from '@atc/execution-imp/test-utils/get-only-imp-name';
import { createLocalPTYProvider } from '@atc/execution-local';
import { ID_RULES, collectUnruledIDPaths } from '@atc/gateway';
import { createClaudeAdapter, createGatewayAdapter } from '@atc/harness-claude';
import { createStubRecordingClaude } from '@atc/harness-claude/test-utils/create-stub-recording-claude';
import { getGatewayConfig } from '@atc/harness-claude/test-utils/get-gateway-config';
import { createTransportCaller, runTool } from '@atc/mcp';
import { createTestFleetClient } from '@atc/mcp/test-utils/create-test-fleet-client';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { createDaemonClient } from '@atc/protocol/client';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createProviderStateDir } from './create-provider-state-dir';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-workspace-trust-');
  const port = createStubImpPort();

  const git = await createGitFixture({ prefix: 'atc-workspace-trust-git-' });

  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

  const guestATC = createStubBin(temporaryDirectory.path, 'atc', {
    script: '#!/bin/sh\necho 1.0.0\n',
  }).path;

  const box = createImpProvider(
    port,
    { guestDir: join(temporaryDirectory.path, 'guest'), guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    box.dispose();
  });

  const rebindBox = createImpProvider(
    port,
    { guestDir: join(temporaryDirectory.path, 'rebind-guest'), rebindChangedAuth: false },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    rebindBox.dispose();
  });

  return {
    directory: temporaryDirectory.path,
    rebindBox,
    guestDir: join(temporaryDirectory.path, 'guest'),
    starts: join(temporaryDirectory.path, 'claude-starts.log'),
    port,
    work: git.work,
    box,
    local: createLocalPTYProvider(),
    fakeClaude,
  };
}

test('it creates the provider folder owner-only', () => {
  const state = createTempDir('atc-provider-state-').path;
  const folder = createProviderStateDir(state, 'box');

  expect(folder).toBe(join(state, 'providers', 'box'));
  expect(statSync(join(state, 'providers', 'box')).mode & 0o777).toBe(0o700);
});

test('it narrows a provider folder that already exists with wider access', () => {
  const state = createTempDir('atc-provider-state-').path;

  createProviderStateDir(state, 'box');
  chmodSync(join(state, 'providers', 'box'), 0o755);
  createProviderStateDir(state, 'box');

  expect(statSync(join(state, 'providers', 'box')).mode & 0o777).toBe(0o700);
});

test('it creates nothing for a target id that leaves the providers folder', () => {
  const state = createTempDir('atc-provider-state-').path;

  expect(createProviderStateDir(state, '../escape')).toBeNull();
  expect(statSync(state).isDirectory()).toBeTrue();
});

test('it starts a brokered gateway on an imp under the settings file of its binding revision', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
              baseURL: 'https://api.z.ai/api/anthropic',
              auth: {
                profiles: ['glm'],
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
    agent: 'glm',
    target: 'box',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const session = join(ctx.directory, 'g', 'sessions', id);

  await waitFor(() => {
    expect(existsSync(join(ctx.directory, 'claude-starts.log'))).toBeTrue();
  });

  const [start] = ctx.port.sessionRequests;

  invariant(start?.kind === 'start', 'expected the harness start');

  const settings: unknown = JSON.parse(
    readFileSync(join(session, 'auth-r1', 'settings.json'), 'utf8'),
  );

  const seeded: unknown = JSON.parse(
    readFileSync(join(session, 'claude-config', '.claude.json'), 'utf8'),
  );

  expect(start.argv).toIncludeAllMembers([
    '--settings',
    join(session, 'auth-r1', 'settings.json'),
    '--permission-mode',
    'default',
  ]);

  expect(settings).toHaveProperty('env.ANTHROPIC_AUTH_TOKEN', 'broker-placeholder');
  expect(settings).not.toHaveProperty('apiKeyHelper');

  expect(seeded).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: { [join(session, 'scratch')]: { hasTrustDialogAccepted: true } },
  });
});

test('it revives a suspended session after a rebind as a fresh guest process under the settings file of the next revision', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
              baseURL: 'https://api.z.ai/api/anthropic',
              auth: {
                profiles: ['glm'],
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
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const session = join(ctx.directory, 'g', 'sessions', id);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.auth.revoke', { session: id });
  await daemon.client.sendRequest('session.auth.rebind', { session: id });
  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(ctx.port.sessionRequests).toHaveLength(3);
  });

  const revived = ctx.port.sessionRequests.at(2);

  invariant(revived?.kind === 'start', 'expected the revived harness start');

  const running = ctx.port.getProcessArgv(revived.name, revived.session);

  expect(running).toContain(join(session, 'auth-r2', 'settings.json'));
  expect(running).not.toContain(join(session, 'auth-r1', 'settings.json'));
});

test('it revives a suspended session after a rebind as a fresh guest process when the outdated one ended while its imp slept', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
              baseURL: 'https://api.z.ai/api/anthropic',
              auth: {
                profiles: ['glm'],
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
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const session = join(ctx.directory, 'g', 'sessions', id);

  await daemon.client.sendRequest('session.kill', { session: id });

  const [first] = ctx.port.sessionRequests;

  invariant(first !== undefined, 'expected the first harness start');

  ctx.port.killProcess(first.name, first.session);

  await waitFor(() => {
    expect(ctx.port.findUndeliveredExit(first.name, first.session)).not.toBeNull();
  });

  await daemon.client.sendRequest('session.auth.revoke', { session: id });
  await daemon.client.sendRequest('session.auth.rebind', { session: id });
  await daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(ctx.port.sessionRequests).toHaveLength(3);
  });

  const revived = ctx.port.sessionRequests.at(2);

  invariant(revived?.kind === 'start', 'expected the revived harness start');

  const running = ctx.port.getProcessArgv(revived.name, revived.session);

  const listed = await daemon.client.sendRequest('session.list');

  expect(running).toContain(join(session, 'auth-r2', 'settings.json'));
  expect(running).not.toContain(join(session, 'auth-r1', 'settings.json'));
  expect(listed).toMatchObject({ sessions: [{ id, state: 'working' }] });
});

test('it refuses to revive a revoked session and starts no harness under its old settings', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
              baseURL: 'https://api.z.ai/api/anthropic',
              auth: {
                profiles: ['glm'],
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
    agent: 'glm',
    target: 'box',
    resume: 'a1',
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.auth.revoke', { session: id });

  const adopt = daemon.client.sendRequest('session.adopt', { session: id, cols: 80, rows: 24 });

  await Promise.allSettled([adopt]);

  expect(adopt).rejects.toMatchObject({ code: 'auth_blocked' });
  expect(ctx.port.sessionRequests).toHaveLength(1);
});

test('it starts a brokered gateway with the placeholder and its own Claude config in the harness env and no credential anywhere', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
              baseURL: 'https://api.z.ai/api/anthropic',
              auth: {
                profiles: ['glm'],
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

  const canary = 'canary-sk-5d1c0a9e7b3f42';

  updateEnv('ANTHROPIC_API_KEY', canary);
  updateEnv('ANTHROPIC_AUTH_TOKEN', canary);

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'glm',
    target: 'box',
  });

  const id = String(getRecord(spawned, 'session')['id']);
  const session = join(ctx.directory, 'g', 'sessions', id);

  await waitFor(() => {
    expect(existsSync(join(ctx.directory, 'claude-starts.log'))).toBeTrue();
  });

  const [start] = ctx.port.sessionRequests;

  invariant(start?.kind === 'start', 'expected the harness start');

  const written = readdirSync(session, { recursive: true, encoding: 'utf8' })
    .map((path) => join(session, path))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');

  expect(start.env).toMatchObject({
    ANTHROPIC_AUTH_TOKEN: 'broker-placeholder',
    CLAUDE_CONFIG_DIR: join(session, 'claude-config'),
    ATC_SESSION_ID: id,
  });

  expect(written).toInclude('broker-placeholder');
  expect(written).not.toInclude(canary);
  expect(JSON.stringify(start)).not.toInclude(canary);
});

test('it refuses a brokered gateway whose env sets a proxy variable before any imp call', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => {
      const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          // A proxy variable in a gateway's env, which the config would refuse.
          createGatewayAdapter(
            {
              ...getGatewayConfig(config, 'glm'),
              id: 'proxied',
              env: { HTTPS_PROXY: 'http://proxy.example:3128' },
            },
            config,
            buildMockHostServices(),
          ),
        ],
        targets: ctx.targets,
        defaultTarget: 'box',
      };
    },
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'proxied',
    target: 'box',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: { agent: 'proxied', problem: 'guest_env_conflict', variable: 'HTTPS_PROXY' },
  });

  expect(ctx.port.calls).toStrictEqual([]);
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it lists a brokered gateway with the bearer placeholder as spawnable and one with another placeholder as not', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => {
      const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
            baseURL: 'https://api.z.ai/api/anthropic',
            auth: {
              profiles: ['glm'],
              placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
            },
          },
          keyed: {
            kind: 'claude',
            bin: ctx.fakeClaude,
            baseURL: 'https://api.z.ai/api/anthropic',
            auth: {
              profiles: ['glm'],
              placeholderEnv: { ANTHROPIC_API_KEY: 'broker-placeholder' },
            },
          },
        },
      });

      return {
        adapters: [
          ...buildAgentAdapters(config, buildMockHostServices()),

          // A proxy variable in a gateway's env, which the config would refuse.
          createGatewayAdapter(
            {
              ...getGatewayConfig(config, 'glm'),
              id: 'proxied',
              env: { HTTPS_PROXY: 'http://proxy.example:3128' },
            },
            config,
            buildMockHostServices(),
          ),
        ],
        targets: ctx.targets,
        defaultTarget: 'box',
      };
    },
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed).toMatchObject({
    agents: [
      { id: 'glm', capabilities: { spawn: true } },
      { id: 'keyed', capabilities: { spawn: false } },
      { id: 'proxied', capabilities: { spawn: false } },
    ],
  });
});

test('it refuses a brokered gateway with an unsupported placeholder before materializing its workspace or touching impd', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            keyed: {
              kind: 'claude',
              bin: ctx.fakeClaude,
              baseURL: 'https://api.z.ai/api/anthropic',
              auth: {
                profiles: ['glm'],
                placeholderEnv: { ANTHROPIC_API_KEY: 'broker-placeholder' },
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

  const cwd = join(daemon.directory, 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd,
    agent: 'keyed',
    target: 'box',
    workspace: { kind: 'path', path: join(daemon.directory, 'source') },
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({
    code: 'auth_placeholder_unsupported',
    data: { agent: 'keyed' },
  });

  expect(ctx.port.calls).toStrictEqual([]);
  expect(existsSync(cwd)).toBeFalse();
  expect(existsSync(join(ctx.directory, 'g'))).toBeFalse();
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a brokered gateway on the local target before materializing its workspace or touching impd', async () => {
  const temporaryDirectory = createTempDir('atc-gateway-guest-auth-');
  const port = createStubImpPort();
  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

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
  };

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

  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
              baseURL: 'https://api.z.ai/api/anthropic',
              auth: {
                profiles: ['glm'],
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

  const cwd = join(daemon.directory, 'ws');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd,
    agent: 'glm',
    target: 'local',
    workspace: { kind: 'path', path: join(daemon.directory, 'source') },
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: { agent: 'glm', target: 'local' },
  });

  expect(ctx.port.calls).toStrictEqual([]);
  expect(existsSync(cwd)).toBeFalse();
  expect(existsSync(join(ctx.directory, 'claude-starts.log'))).toBeFalse();
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it trusts only the resolved cloned root after an opted-in brokered launch', async () => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.box },
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const parent = join(ctx.directory, 'physical');
  const alias = join(ctx.directory, 'alias');

  mkdirSync(parent);
  symlinkSync(parent, alias);

  const root = join(parent, 'clone');

  const spawned = await daemon.client.sendRequest('session.spawn', {
    trustClonedWorkspace: true,
    cwd: join(alias, 'clone'),
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await waitFor(() => {
    expect(existsSync(ctx.starts)).toBeTrue();
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const config: unknown = JSON.parse(
    readFileSync(join(ctx.guestDir, 'sessions', id, 'claude-config', '.claude.json'), 'utf8'),
  );

  const [start] = ctx.port.sessionRequests;

  invariant(start?.kind === 'start', 'expected harness start');

  expect(config).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: {
      [join(ctx.guestDir, 'sessions', id, 'scratch')]: { hasTrustDialogAccepted: true },
      [root]: { hasTrustDialogAccepted: true, enableAllProjectMcpServers: true },
    },
  });

  expect(start.argv).toIncludeAllMembers(['--permission-mode', 'default']);
  expect(start.argv).not.toContain('--dangerously-skip-permissions');

  expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe(
    readFileSync(join(ctx.work, 'README.md'), 'utf8'),
  );
});

test.each([
  ['unset', {}],
  ['false', { trustClonedWorkspace: false }],
])('it leaves cloned workspaces untrusted with opt-in %s', async (_label, launch) => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.box },
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    ...launch,
    cwd: join(ctx.directory, 'clone'),
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await waitFor(() => {
    expect(existsSync(ctx.starts)).toBeTrue();
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const config: unknown = JSON.parse(
    readFileSync(join(ctx.guestDir, 'sessions', id, 'claude-config', '.claude.json'), 'utf8'),
  );

  expect(config).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: { [join(ctx.guestDir, 'sessions', id, 'scratch')]: { hasTrustDialogAccepted: true } },
  });
});

test('it refuses trust for an existing folder before touching the imp', async () => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.box },
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
    trustClonedWorkspace: true,
  });

  expect(spawn).rejects.toMatchObject({ code: 'bad_args' });
  expect(ctx.port.calls).toStrictEqual([]);
});

test.each([
  ['unset', 'true', {}, { trustClonedWorkspace: true }],
  ['true', 'unset', { trustClonedWorkspace: true }, {}],
])(
  'it seeds no trust before the clone is verified with target %s and launch %s',
  async (_targetLabel, _launchLabel, targetOptions, launch) => {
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

    const daemon = await startTestDaemon({
      options: () => {
        const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            claude: { bin: ctx.fakeClaude },
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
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
            createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
          ],
          gitTransports: ['file'],
          defaultTarget: 'box',
          targets: [
            {
              id: 'box',
              kind: 'imp',
              options: targetOptions,
              identity: 'imp:test',
              provider: ctx.box,
            },
            {
              id: 'local',
              kind: 'local-pty',
              options: targetOptions,
              identity: 'local:test',
              provider: ctx.local,
            },
          ],
        };
      },
    });

    const hold = ctx.port.startCommandHold('rev-parse');

    registerTestCleanup(() => {
      hold.stop();
    });

    const spawn = daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: join(ctx.directory, 'clone'),
      agent: 'glm',
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    });

    // Settling the spawn keeps a failure from the daemon's cleanup from going unhandled.
    void Promise.allSettled([spawn]);

    await hold.entered;

    const [id] = readdirSync(join(ctx.guestDir, 'sessions'));

    invariant(id !== undefined, 'expected prepared guest');

    const seed: unknown = JSON.parse(
      readFileSync(join(ctx.guestDir, 'sessions', id, 'claude-config-seed.json'), 'utf8'),
    );

    expect(seed).toStrictEqual({
      hasCompletedOnboarding: true,
      hasSeenAutoModeOutsideReadPrompt: true,
      projects: {
        [join(ctx.guestDir, 'sessions', id, 'scratch')]: { hasTrustDialogAccepted: true },
      },
    });
  },
);

test.each([
  ['unset', 'true', {}, { trustClonedWorkspace: true }],
  ['true', 'unset', { trustClonedWorkspace: true }, {}],
])(
  'it launches nothing once the clone no longer matches its source with target %s and launch %s',
  async (_targetLabel, _launchLabel, targetOptions, launch) => {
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

    const daemon = await startTestDaemon({
      options: () => {
        const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            claude: { bin: ctx.fakeClaude },
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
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
            createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
          ],
          gitTransports: ['file'],
          defaultTarget: 'box',
          targets: [
            {
              id: 'box',
              kind: 'imp',
              options: targetOptions,
              identity: 'imp:test',
              provider: ctx.box,
            },
            {
              id: 'local',
              kind: 'local-pty',
              options: targetOptions,
              identity: 'local:test',
              provider: ctx.local,
            },
          ],
        };
      },
    });

    const hold = ctx.port.startCommandHold('rev-parse');

    registerTestCleanup(() => {
      hold.stop();
    });

    const root = join(ctx.directory, 'clone');

    const spawn = daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: root,
      agent: 'glm',
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    });

    await hold.entered;

    writeFileSync(join(root, 'README.md'), 'changed\n');

    hold.stop();

    await Promise.allSettled([spawn]);

    expect(spawn).rejects.toMatchObject({
      code: 'workspace_mismatch',
      data: { phase: 'verifying' },
    });

    expect(ctx.port.sessionRequests).toStrictEqual([]);
    expect(existsSync(ctx.starts)).toBeFalse();
  },
);

test('it refuses clone trust for stock Claude on an imp target before preparing a host', async () => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.box },
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const root = join(ctx.directory, 'clone');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: root,
    agent: 'claude',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    trustClonedWorkspace: true,
  });

  expect(spawn).rejects.toMatchObject({ code: 'unsupported' });
  expect(ctx.port.calls).toStrictEqual([]);
  expect(existsSync(root)).toBeFalse();
  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses clone trust for a gateway on the local target before cloning', async () => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.box },
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const root = join(ctx.directory, 'clone');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: root,
    agent: 'glm',
    target: 'local',
    workspace: { kind: 'path', path: ctx.work },
    trustClonedWorkspace: true,
  });

  expect(spawn).rejects.toMatchObject({ code: 'auth_target_unsupported' });
  expect(existsSync(root)).toBeFalse();
  expect(existsSync(ctx.starts)).toBeFalse();
});

test.each([
  ['unset', 'true', {}, { trustClonedWorkspace: true }],
  ['true', 'unset', { trustClonedWorkspace: true }, {}],
])(
  "it keeps an existing guest config's state, adding only the outside-read offer mark, during an opted-in clone launch with target %s and launch %s",
  async (_targetLabel, _launchLabel, targetOptions, launch) => {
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

    const daemon = await startTestDaemon({
      options: () => {
        const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            claude: { bin: ctx.fakeClaude },
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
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
            createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
          ],
          gitTransports: ['file'],
          defaultTarget: 'box',
          targets: [
            {
              id: 'box',
              kind: 'imp',
              options: targetOptions,
              identity: 'imp:test',
              provider: ctx.box,
            },
            {
              id: 'local',
              kind: 'local-pty',
              options: targetOptions,
              identity: 'local:test',
              provider: ctx.local,
            },
          ],
        };
      },
    });

    const hold = ctx.port.startCommandHold('rev-parse');

    registerTestCleanup(() => {
      hold.stop();
    });

    const existing =
      '{"hasCompletedOnboarding":true,"projects":{"/previous":{"hasTrustDialogAccepted":false}},"custom":"preserve"}\n';

    const spawn = daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: join(ctx.directory, 'clone'),
      agent: 'glm',
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    });

    await hold.entered;

    const [id] = readdirSync(join(ctx.guestDir, 'sessions'));

    invariant(id !== undefined, 'expected prepared guest');

    const configDir = join(ctx.guestDir, 'sessions', id, 'claude-config');

    mkdirSync(configDir);
    writeFileSync(join(configDir, '.claude.json'), existing);

    hold.stop();

    await spawn;

    await waitFor(() => {
      expect(existsSync(ctx.starts)).toBeTrue();
    });

    expect(readFileSync(join(configDir, '.claude.json'), 'utf8')).toBe(
      '{"hasSeenAutoModeOutsideReadPrompt": true,"hasCompletedOnboarding":true,"projects":{"/previous":{"hasTrustDialogAccepted":false}},"custom":"preserve"}\n',
    );
  },
);

test.each([
  ['unset', 'true', {}, { trustClonedWorkspace: true }],
  ['true', 'unset', { trustClonedWorkspace: true }, {}],
])(
  'it removes a child clone after the trust-seed transfer fails with target %s and launch %s',
  async (_targetLabel, _launchLabel, targetOptions, launch) => {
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

    const daemon = await startTestDaemon({
      options: () => {
        const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            claude: { bin: ctx.fakeClaude },
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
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
            createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
          ],
          gitTransports: ['file'],
          defaultTarget: 'box',
          targets: [
            {
              id: 'box',
              kind: 'imp',
              options: targetOptions,
              identity: 'imp:test',
              provider: ctx.box,
            },
            {
              id: 'local',
              kind: 'local-pty',
              options: targetOptions,
              identity: 'local:test',
              provider: ctx.local,
            },
          ],
        };
      },
    });

    const parent = await daemon.client.sendRequest('session.spawn', {
      cwd: ctx.work,
      agent: 'glm',
      target: 'box',
      trustClonedWorkspace: false,
    });

    const parentID = String(getRecord(parent, 'session')['id']);
    const root = join(ctx.directory, 'child');
    const hold = ctx.port.startCommandHold('rev-parse');

    registerTestCleanup(() => {
      hold.stop();
    });

    const spawn = daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: root,
      agent: 'glm',
      target: 'box',
      parent: parentID,
      workspace: { kind: 'path', path: ctx.work },
    });

    await hold.entered;

    const id = readdirSync(join(ctx.guestDir, 'sessions')).find(
      (candidate) => candidate !== parentID,
    );

    invariant(id !== undefined, 'expected child guest');

    const clonedAtHold = existsSync(root);
    const guest = join(ctx.guestDir, 'sessions', id);

    renameSync(guest, `${guest}-saved`);
    writeFileSync(guest, 'blocks seed transfer');

    hold.stop();

    expect(spawn).rejects.toMatchObject({
      code: 'internal',
      message: `tar exited 1 unpacking into ${guest}`,
    });

    expect(clonedAtHold).toBeTrue();
    expect(existsSync(root)).toBeFalse();
  },
);

test.each([
  ['unset', 'true', {}, { trustClonedWorkspace: true }],
  ['true', 'unset', { trustClonedWorkspace: true }, {}],
])(
  'it permits a keyed retry of a child launch whose trust-seed transfer failed with target %s and launch %s',
  async (_targetLabel, _launchLabel, targetOptions, launch) => {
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

    const daemon = await startTestDaemon({
      options: () => {
        const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            claude: { bin: ctx.fakeClaude },
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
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
            createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
          ],
          gitTransports: ['file'],
          defaultTarget: 'box',
          targets: [
            {
              id: 'box',
              kind: 'imp',
              options: targetOptions,
              identity: 'imp:test',
              provider: ctx.box,
            },
            {
              id: 'local',
              kind: 'local-pty',
              options: targetOptions,
              identity: 'local:test',
              provider: ctx.local,
            },
          ],
        };
      },
    });

    const parent = await daemon.client.sendRequest('session.spawn', {
      cwd: ctx.work,
      agent: 'glm',
      target: 'box',
      trustClonedWorkspace: false,
    });

    const parentID = String(getRecord(parent, 'session')['id']);
    const hold = ctx.port.startCommandHold('rev-parse');

    registerTestCleanup(() => {
      hold.stop();
    });

    const failed = daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: join(ctx.directory, 'child'),
      agent: 'glm',
      target: 'box',
      parent: parentID,
      workspace: { kind: 'path', path: ctx.work },
      idempotencyKey: 'trust-transfer-retry',
    });

    await hold.entered;

    const id = readdirSync(join(ctx.guestDir, 'sessions')).find(
      (candidate) => candidate !== parentID,
    );

    invariant(id !== undefined, 'expected child guest');

    const guest = join(ctx.guestDir, 'sessions', id);

    renameSync(guest, `${guest}-saved`);
    writeFileSync(guest, 'blocks seed transfer');

    hold.stop();

    await Promise.allSettled([failed]);

    const retried = await daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: join(ctx.directory, 'child'),
      agent: 'glm',
      target: 'box',
      parent: parentID,
      workspace: { kind: 'path', path: ctx.work },
      idempotencyKey: 'trust-transfer-retry',
    });

    const parentState = await daemon.client.sendRequest('session.get', { session: parentID });

    expect(failed).rejects.toMatchObject({
      code: 'internal',
      message: `tar exited 1 unpacking into ${guest}`,
    });

    expect(getRecord(retried, 'session')).toMatchObject({ alive: true, parent: parentID });
    expect(getRecord(parentState, 'session')).toMatchObject({ alive: true });
  },
);

test.each([
  ['unset', 'unset', {}, {}],
  ['false', 'unset', { trustClonedWorkspace: false }, {}],
  ['unset', 'false', {}, { trustClonedWorkspace: false }],
  ['false', 'false', { trustClonedWorkspace: false }, { trustClonedWorkspace: false }],
  ['true', 'false', { trustClonedWorkspace: true }, { trustClonedWorkspace: false }],
])(
  'it leaves the clone untrusted for target trust %s and launch override %s',
  async (_targetLabel, _launchLabel, targetOptions, launch) => {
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

    const daemon = await startTestDaemon({
      options: () => {
        const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            claude: { bin: ctx.fakeClaude },
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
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
            createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
          ],
          gitTransports: ['file'],
          defaultTarget: 'box',
          targets: [
            {
              id: 'box',
              kind: 'imp',
              options: targetOptions,
              identity: 'imp:test',
              provider: ctx.box,
            },
            {
              id: 'local',
              kind: 'local-pty',
              options: targetOptions,
              identity: 'local:test',
              provider: ctx.local,
            },
          ],
        };
      },
    });

    const spawned = await daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: join(ctx.directory, 'clone'),
      agent: 'glm',
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    });

    await waitFor(() => {
      expect(existsSync(ctx.starts)).toBeTrue();
    });

    const id = String(getRecord(spawned, 'session')['id']);

    const config: unknown = JSON.parse(
      readFileSync(join(ctx.guestDir, 'sessions', id, 'claude-config', '.claude.json'), 'utf8'),
    );

    expect(config).toStrictEqual({
      hasCompletedOnboarding: true,
      hasSeenAutoModeOutsideReadPrompt: true,
      projects: {
        [join(ctx.guestDir, 'sessions', id, 'scratch')]: { hasTrustDialogAccepted: true },
      },
    });
  },
);

test.each([
  ['true', 'unset', { trustClonedWorkspace: true }, {}],
  ['unset', 'true', {}, { trustClonedWorkspace: true }],
  ['false', 'true', { trustClonedWorkspace: false }, { trustClonedWorkspace: true }],
  ['true', 'true', { trustClonedWorkspace: true }, { trustClonedWorkspace: true }],
])(
  'it trusts the clone for target trust %s and launch override %s',
  async (_targetLabel, _launchLabel, targetOptions, launch) => {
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

    const daemon = await startTestDaemon({
      options: () => {
        const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
          authProfiles: {
            glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
          },
          agents: {
            claude: { bin: ctx.fakeClaude },
            glm: {
              kind: 'claude',
              bin: ctx.fakeClaude,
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
            createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
          ],
          gitTransports: ['file'],
          defaultTarget: 'box',
          targets: [
            {
              id: 'box',
              kind: 'imp',
              options: targetOptions,
              identity: 'imp:test',
              provider: ctx.box,
            },
            {
              id: 'local',
              kind: 'local-pty',
              options: targetOptions,
              identity: 'local:test',
              provider: ctx.local,
            },
          ],
        };
      },
    });

    const root = join(ctx.directory, 'clone');

    const spawned = await daemon.client.sendRequest('session.spawn', {
      ...launch,
      cwd: root,
      agent: 'glm',
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
    });

    await waitFor(() => {
      expect(existsSync(ctx.starts)).toBeTrue();
    });

    const id = String(getRecord(spawned, 'session')['id']);

    const config: unknown = JSON.parse(
      readFileSync(join(ctx.guestDir, 'sessions', id, 'claude-config', '.claude.json'), 'utf8'),
    );

    expect(config).toStrictEqual({
      hasCompletedOnboarding: true,
      hasSeenAutoModeOutsideReadPrompt: true,
      projects: {
        [join(ctx.guestDir, 'sessions', id, 'scratch')]: { hasTrustDialogAccepted: true },
        [root]: { hasTrustDialogAccepted: true, enableAllProjectMcpServers: true },
      },
    });
  },
);

test('it refuses an inherited trust default without a clone before touching the imp', async () => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          {
            id: 'box',
            kind: 'imp',
            options: { trustClonedWorkspace: true },
            identity: 'imp:test',
            provider: ctx.box,
          },
          {
            id: 'local',
            kind: 'local-pty',
            options: { trustClonedWorkspace: true },
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
  });

  expect(spawn).rejects.toMatchObject({ code: 'bad_args' });
  expect(ctx.port.calls).toStrictEqual([]);
});

test('it refuses inherited clone trust for stock Claude on an imp target', async () => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          {
            id: 'box',
            kind: 'imp',
            options: { trustClonedWorkspace: true },
            identity: 'imp:test',
            provider: ctx.box,
          },
          {
            id: 'local',
            kind: 'local-pty',
            options: { trustClonedWorkspace: true },
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'clone'),
    agent: 'claude',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  expect(spawn).rejects.toMatchObject({ code: 'unsupported' });
  expect(ctx.port.calls).toStrictEqual([]);
});

test('it rebinds the host of a session whose restore was refused for a changed auth selection', async () => {
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-run-tool-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: ctx.local,
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.rebindBox },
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
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-run-tool-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: ctx.local,
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.rebindBox },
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
  const ctx = await setupTest();

  let judgeSelected = false;

  const glm = buildStubBrokeredAgentAdapter({
    id: 'glm',
    brokerRequired: true,
    isSelected: () => true,
    isJudgeSelected: () => judgeSelected,
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-run-tool-auth-daemon-',
    options: () => ({
      adapter: glm,
      adapters: [glm],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: ctx.local,
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.rebindBox },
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

  const owner = createTransportCaller(daemon.socketPath, daemon.build, (path) =>
    createDaemonClient(path),
  );

  registerTestCleanup(() => owner.stop());

  const caller = createTestFleetClient(owner, { id: 'ops', name: 'ops-console' });

  const rebound = runTool(
    caller,
    'atc_session_auth_rebind',
    { session: id },
    { callerSessionID: null },
  );

  await rebound.catch(() => null);

  const grants = await ctx.port.readGrants(imp);

  expect(rebound).rejects.toMatchObject({ code: 'unauthorized' });
  expect(grants).toStrictEqual(['glm']);
});

test('it has a gateway rule for every id in a session.get answer of a session with a host', async () => {
  const ctx = await setupTest();

  const daemon = await startTestDaemon({
    prefix: 'atc-id-rules-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({ bin: ctx.fakeClaude, args: [] }),
      }),
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local-pty:test',
          provider: ctx.local,
        },
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.box },
      ],
      defaultTarget: 'local',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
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

test('it permits an ordinary folder launch when false overrides inherited trust', async () => {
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

  const daemon = await startTestDaemon({
    options: () => {
      const agents = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        authProfiles: {
          glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
        },
        agents: {
          claude: { bin: ctx.fakeClaude },
          glm: {
            kind: 'claude',
            bin: ctx.fakeClaude,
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
          createClaudeAdapter(getAgentEntry(agents, 'claude'), agents, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        defaultTarget: 'box',
        targets: [
          {
            id: 'box',
            kind: 'imp',
            options: { trustClonedWorkspace: true },
            identity: 'imp:test',
            provider: ctx.box,
          },
          {
            id: 'local',
            kind: 'local-pty',
            options: { trustClonedWorkspace: true },
            identity: 'local:test',
            provider: ctx.local,
          },
        ],
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'glm',
    target: 'box',
    trustClonedWorkspace: false,
  });

  await waitFor(() => {
    expect(existsSync(ctx.starts)).toBeTrue();
  });

  const id = String(getRecord(spawned, 'session')['id']);

  const config: unknown = JSON.parse(
    readFileSync(join(ctx.guestDir, 'sessions', id, 'claude-config', '.claude.json'), 'utf8'),
  );

  expect(config).toStrictEqual({
    hasCompletedOnboarding: true,
    hasSeenAutoModeOutsideReadPrompt: true,
    projects: { [join(ctx.guestDir, 'sessions', id, 'scratch')]: { hasTrustDialogAccepted: true } },
  });
});
