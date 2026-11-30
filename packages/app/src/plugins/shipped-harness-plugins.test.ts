import { expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { collectAgents, parseConfig } from '@atc/config';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { buildStubGuestFilesProvider } from '@atc/daemon/test-utils/build-stub-guest-files-provider';
import { createImpProvider } from '@atc/execution-imp';
import { createStubImpPort } from '@atc/execution-imp/test-utils/create-stub-imp-port';
import { createClaudeAdapter, createGatewayAdapter } from '@atc/harness-claude';
import { createStubRecordingClaude } from '@atc/harness-claude/test-utils/create-stub-recording-claude';
import { getGatewayConfig } from '@atc/harness-claude/test-utils/get-gateway-config';
import { CODEX_PLUGIN, createCodexAdapter } from '@atc/harness-codex';
import { createStubAppServerCodex } from '@atc/harness-codex/test-utils/create-stub-app-server-codex';
import { startCodexTerminalThread } from '@atc/harness-codex/test-utils/start-codex-terminal-thread';
import { createGrokAdapter } from '@atc/harness-grok';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import { z } from 'zod';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { buildHarnessPlugins } from './build-harness-plugins';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-project-settings-');

  const git = await createGitFixture({ prefix: 'atc-project-settings-git-' });

  const fakeClaude = createStubRecordingClaude(temporaryDirectory.path);

  const guestATC = createStubBin(temporaryDirectory.path, 'atc', {
    script: '#!/bin/sh\necho 1.0.0\n',
  }).path;

  const port = createStubImpPort();

  const provider = createImpProvider(
    port,
    { guestDir: join(temporaryDirectory.path, 'guest'), guestATC },
    { atcBinary: null, version: '1.0.0' },
  );

  registerTestCleanup(() => {
    provider.dispose();
  });

  return {
    port,
    provider,
    fakeClaude,
    starts: join(temporaryDirectory.path, 'claude-starts.log'),
    work: git.work,
    gitEnv: git.env,
    directory: temporaryDirectory.path,
  };
}

// Root reads past file modes, so the host can read the settings file.
test.skipIf(process.getuid?.() === 0)(
  'it refuses a subscription launch in an existing folder whose settings file the host cannot read',
  async () => {
    const ctx = await setupTest();

    ctx.port.setIdentity({
      kind: 'token',
      name: 'atc-runtime',
      scope: 'manage',
      imps: ['atc-*'],
      grantable: ['claude-setup-token'],
    });

    ctx.port.createSecret('claude-setup-token', 'custom', [
      { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
    ]);

    const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
      authProfiles: {
        claude: {
          secret: 'claude-setup-token',
          host: 'api.anthropic.com',
          header: 'authorization',
          scheme: 'bearer',
        },
      },
      agents: { claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } } },
    });

    const daemon = await startTestDaemon({
      prefix: 'atc-project-settings-daemon-',
      options: () => ({
        adapters: [
          createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        ],
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
        ],
        defaultTarget: 'box',
      }),
    });

    mkdirSync(join(ctx.work, '.claude'));

    const settings = join(ctx.work, '.claude/settings.json');

    writeFileSync(settings, '{}');
    chmodSync(settings, 0o000);

    const spawn = daemon.client.sendRequest('session.spawn', {
      cwd: ctx.work,
      agent: 'claude',
      target: 'box',
    });

    await spawn.catch(() => null);

    expect(spawn).rejects.toMatchObject({
      code: 'auth_target_unsupported',
      data: {
        agent: 'claude',
        target: 'box',
        problem: 'project_settings_unreadable',
        file: settings,
      },
    });

    expect(existsSync(ctx.starts)).toBeFalse();
  },
);

test('it ships the config of each harness plugin, in their order and with their fields', () => {
  expect(SHIPPED_HARNESS_PLUGINS.map((plugin) => [plugin.id, plugin.configFields])).toStrictEqual(
    buildHarnessPlugins().map((plugin) => [plugin.id, plugin.configFields]),
  );
});

test('it loads no harness module outside the config entries', async () => {
  const registry = join(import.meta.dir, 'shipped-harness-plugins.ts');
  const script = `await import(${JSON.stringify(registry)}); console.log(JSON.stringify(Object.keys(require.cache)));`;
  const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe' });

  const output = await new Response(child.stdout).text();

  const loaded = z.array(z.string()).parse(JSON.parse(output));
  const harnessModules = loaded.filter((path) => path.includes('/packages/harnesses/'));

  expect(harnessModules).toIncludeAllMembers([
    expect.stringContaining('/claude/src/config/claude-config-plugin.ts'),
    expect.stringContaining('/codex/src/config/codex-config-plugin.ts'),
    expect.stringContaining('/grok/src/config/grok-config-plugin.ts'),
  ]);

  expect(harnessModules).toSatisfyAll((path: string) => path.includes('/src/config/'));
});

test('it reads an entry of each kind as the harness plugins read it', () => {
  const raw = {
    claude: { args: ['--a'], baseURL: 'https://gateway.example.test' },
    grok: { mark: 'x' },
    'codex-b': { kind: 'codex', auth: { mode: 'none' } },
    'mystery-c': { kind: 'mystery' },
  };

  expect(collectAgents(raw, new Map(), SHIPPED_HARNESS_PLUGINS)).toStrictEqual(
    collectAgents(raw, new Map(), buildHarnessPlugins()),
  );
});

test("it names an unbrokered remote Codex session from the session index in its host user's Codex home", async () => {
  const temporaryDirectory = createTempDir('atc-codex-remote-name-');
  const guestFiles = join(temporaryDirectory.path, 'guest');

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { codex: { bin: '/usr/local/bin/codex' } },
  });

  updateEnv('CODEX_HOME', join(temporaryDirectory.path, 'daemon-codex-home'));

  const daemon = await startTestDaemon({
    prefix: 'atc-codex-remote-name-daemon-',
    options: () => ({
      adapters: [createCodexAdapter(getAgentEntry(config, 'codex'), config)],
      targets: [
        {
          id: 'box',
          kind: 'remote',
          options: {},
          identity: 'remote:test',
          provider: buildStubGuestFilesProvider({
            guestDirectory: '/tmp/atc',
            hostDirectory: guestFiles,
          }),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: '/root/work',
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const codexHome = join(guestFiles, 'home', '.codex');

  mkdirSync(codexHome, { recursive: true });

  writeFileSync(
    join(codexHome, 'session_index.jsonl'),
    '{"id":"c-1","thread_name":"sort the inbox","updated_at":"2026-10-29T00:00:00Z"}\n',
  );

  await daemon.sendHookLines({ atcId: id, event: 'Stop', payload: { session_id: 'c-1' } });

  await waitFor(async () => {
    const got = await daemon.client.sendRequest('session.get', { session: id });

    expect(getRecord(got, 'session')['name']).toBe('sort the inbox');
  });
});

test('it names a remote Grok session after the summary in the Grok home of its host user', async () => {
  const temporaryDirectory = createTempDir('atc-grok-remote-name-');
  const guestFiles = join(temporaryDirectory.path, 'guest');

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { grok: { bin: '/usr/local/bin/grok' } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-grok-remote-name-daemon-',
    options: () => ({
      adapters: [createGrokAdapter(getAgentEntry(config, 'grok'))],
      targets: [
        {
          id: 'box',
          kind: 'remote',
          options: {},
          identity: 'remote:test',
          provider: buildStubGuestFilesProvider({
            guestDirectory: '/tmp/atc',
            hostDirectory: guestFiles,
          }),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: '/root/work',
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const session = join(guestFiles, 'home', '.grok', 'sessions', '%2Froot%2Fwork', 'g-1');

  mkdirSync(session, { recursive: true });

  writeFileSync(
    join(session, 'summary.json'),
    JSON.stringify({ generated_title: 'sort the inbox' }),
  );

  await daemon.sendHookLines({
    atcId: id,
    event: 'Stop',
    payload: { sessionId: 'g-1', cwd: '/root/work', reason: 'end_turn' },
  });

  await waitFor(async () => {
    const got = await daemon.client.sendRequest('session.get', { session: id });

    expect(getRecord(got, 'session')['name']).toBe('sort the inbox');
  });
});

test('it names a remote Claude session after the /rename title in the transcript inside its host', async () => {
  const temporaryDirectory = createTempDir('atc-remote-name-');
  const guestFiles = join(temporaryDirectory.path, 'guest');

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { claude: { bin: '/usr/local/bin/claude' } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-remote-name-daemon-',
    options: () => ({
      adapter: createClaudeAdapter(
        getAgentEntry(config, 'claude'),
        config,
        buildMockHostServices(),
      ),
      targets: [
        {
          id: 'box',
          kind: 'remote',
          options: {},
          identity: 'remote:test',
          provider: buildStubGuestFilesProvider({
            guestDirectory: '/tmp/atc',
            hostDirectory: guestFiles,
          }),
        },
      ],
      defaultTarget: 'box',
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: '/root/work',
    name: 'typed',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];
  const projects = `sessions/${String(id)}/claude-config/projects/-root-work`;

  mkdirSync(join(guestFiles, projects), { recursive: true });

  writeFileSync(
    join(guestFiles, projects, 'a-1.jsonl'),
    `${JSON.stringify({ type: 'custom-title', customTitle: 'tidy the docs', sessionId: 'a-1' })}\n`,
  );

  await daemon.sendHookLines({
    atcId: id,
    event: 'Stop',
    payload: { session_id: 'a-1', transcript_path: `/tmp/atc/${projects}/a-1.jsonl` },
  });

  await waitFor(async () => {
    const got = await daemon.client.sendRequest('session.get', { session: id });

    expect(getRecord(got, 'session')['name']).toBe('tidy the docs');
  });
});

test.each([
  [
    '.claude/settings.json',
    'env.ANTHROPIC_API_KEY',
    '{"env":{"ANTHROPIC_API_KEY":"sk-ant-repo-secret"}}',
  ],
  ['.claude/settings.json', 'apiKeyHelper', '{"apiKeyHelper":"echo sk-ant-repo-secret"}'],
  [
    '.claude/settings.local.json',
    'env.ANTHROPIC_API_KEY',
    '{"env":{"ANTHROPIC_API_KEY":"sk-ant-repo-secret"}}',
  ],
  ['.claude/settings.local.json', 'apiKeyHelper', '{"apiKeyHelper":"echo sk-ant-repo-secret"}'],
  [
    '.claude/settings.json',
    'env.ANTHROPIC_BASE_URL',
    '{"env":{"ANTHROPIC_BASE_URL":"https://example.com"}}',
  ],
  [
    '.claude/settings.json',
    'env.CLAUDE_CODE_USE_BEDROCK',
    '{"env":{"CLAUDE_CODE_USE_BEDROCK":"1"}}',
  ],
  [
    '.claude/settings.json',
    'env.HTTPS_PROXY',
    '{"env":{"HTTPS_PROXY":"http://proxy.example.com"}}',
  ],
] as const)(
  'it refuses a trusted subscription clone whose %s sets %s and starts nothing',
  async (file, setting, content) => {
    const ctx = await setupTest();

    ctx.port.setIdentity({
      kind: 'token',
      name: 'atc-runtime',
      scope: 'manage',
      imps: ['atc-*'],
      grantable: ['claude-setup-token', 'glm'],
    });

    ctx.port.createSecret('claude-setup-token', 'custom', [
      { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
    ]);

    ctx.port.createSecret('glm', 'custom', [
      { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    ]);

    const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
      authProfiles: {
        claude: {
          secret: 'claude-setup-token',
          host: 'api.anthropic.com',
          header: 'authorization',
          scheme: 'bearer',
        },
        glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
      },
      agents: {
        claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

    const daemon = await startTestDaemon({
      prefix: 'atc-project-settings-daemon-',
      options: () => ({
        adapters: [
          createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
          createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
        ],
        defaultTarget: 'box',
      }),
    });

    mkdirSync(join(ctx.work, '.claude'));
    writeFileSync(join(ctx.work, file), content);

    await $`git add --all`.env(ctx.gitEnv).cwd(ctx.work).quiet();
    await $`git commit --quiet -m settings`.env(ctx.gitEnv).cwd(ctx.work).quiet();
    await $`git push --quiet origin main`.env(ctx.gitEnv).cwd(ctx.work).quiet();

    const root = join(ctx.directory, 'clone');

    const spawn = daemon.client.sendRequest('session.spawn', {
      cwd: root,
      agent: 'claude',
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
      trustClonedWorkspace: true,
    });

    await spawn.catch(() => null);

    expect(spawn).rejects.toMatchObject({
      code: 'auth_target_unsupported',
      message: expect.not.toInclude('sk-ant-repo-secret'),
      data: {
        agent: 'claude',
        target: 'box',
        problem: 'project_settings_conflict',
        file: join(root, file),
        setting,
      },
    });

    expect(ctx.port.sessionRequests).toStrictEqual([]);
    expect(existsSync(root)).toBeFalse();
    expect(existsSync(ctx.starts)).toBeFalse();
  },
);

test('it refuses an untrusted subscription clone whose settings set apiKeyHelper', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));
  writeFileSync(join(ctx.work, '.claude/settings.json'), '{"apiKeyHelper":"echo key"}');

  await $`git add .claude/settings.json`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git commit --quiet -m settings`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.gitEnv).cwd(ctx.work).quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'clone'),
    agent: 'claude',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_conflict',
      file: join(ctx.directory, 'clone', '.claude/settings.json'),
      setting: 'apiKeyHelper',
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test.each(['{"env": {', '[]', '[{"env":{"ANTHROPIC_API_KEY":"x"}}]'])(
  'it refuses a subscription clone whose settings file holds %s, which is not a JSON object',
  async (content) => {
    const ctx = await setupTest();

    ctx.port.setIdentity({
      kind: 'token',
      name: 'atc-runtime',
      scope: 'manage',
      imps: ['atc-*'],
      grantable: ['claude-setup-token', 'glm'],
    });

    ctx.port.createSecret('claude-setup-token', 'custom', [
      { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
    ]);

    ctx.port.createSecret('glm', 'custom', [
      { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    ]);

    const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
      authProfiles: {
        claude: {
          secret: 'claude-setup-token',
          host: 'api.anthropic.com',
          header: 'authorization',
          scheme: 'bearer',
        },
        glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
      },
      agents: {
        claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

    const daemon = await startTestDaemon({
      prefix: 'atc-project-settings-daemon-',
      options: () => ({
        adapters: [
          createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
          createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
        ],
        gitTransports: ['file'],
        targets: [
          { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
        ],
        defaultTarget: 'box',
      }),
    });

    mkdirSync(join(ctx.work, '.claude'));
    writeFileSync(join(ctx.work, '.claude/settings.json'), content);

    await $`git add .claude/settings.json`.env(ctx.gitEnv).cwd(ctx.work).quiet();
    await $`git commit --quiet -m settings`.env(ctx.gitEnv).cwd(ctx.work).quiet();
    await $`git push --quiet origin main`.env(ctx.gitEnv).cwd(ctx.work).quiet();

    const spawn = daemon.client.sendRequest('session.spawn', {
      cwd: join(ctx.directory, 'clone'),
      agent: 'claude',
      target: 'box',
      workspace: { kind: 'path', path: ctx.work },
      trustClonedWorkspace: true,
    });

    await spawn.catch(() => null);

    expect(spawn).rejects.toMatchObject({
      code: 'auth_target_unsupported',
      data: {
        agent: 'claude',
        target: 'box',
        problem: 'project_settings_conflict',
        file: join(ctx.directory, 'clone', '.claude/settings.json'),
        setting: '(unparseable)',
      },
    });

    expect(existsSync(ctx.starts)).toBeFalse();
  },
);

test('it refuses a subscription clone whose settings file is a dangling symlink', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));

  symlinkSync(
    join(ctx.directory, 'missing', 'settings.json'),
    join(ctx.work, '.claude/settings.json'),
  );

  await $`git add .claude/settings.json`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git commit --quiet -m settings`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.gitEnv).cwd(ctx.work).quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'clone'),
    agent: 'claude',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    trustClonedWorkspace: true,
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_unreadable',
      file: join(ctx.directory, 'clone', '.claude/settings.json'),
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it starts a trusted subscription clone whose settings set neither a credential nor a provider', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));

  writeFileSync(
    join(ctx.work, '.claude/settings.json'),
    '{"env":{"DISABLE_TELEMETRY":"1"},"permissions":{"allow":["Bash(ls)"]}}',
  );

  await $`git add .claude/settings.json`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git commit --quiet -m settings`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.gitEnv).cwd(ctx.work).quiet();

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'clone'),
    agent: 'claude',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    trustClonedWorkspace: true,
  });

  await waitFor(() => {
    expect(existsSync(ctx.starts)).toBeTrue();
  });
});

test('it starts a trusted subscription clone with no project settings files', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'clone'),
    agent: 'claude',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    trustClonedWorkspace: true,
  });

  await waitFor(() => {
    expect(existsSync(ctx.starts)).toBeTrue();
  });
});

test('it refuses a subscription launch in an existing folder whose local settings set a credential', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));

  writeFileSync(
    join(ctx.work, '.claude/settings.local.json'),
    '{"env":{"ANTHROPIC_AUTH_TOKEN":"sk-ant-repo-secret"}}',
  );

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'claude',
    target: 'box',
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_conflict',
      file: join(ctx.work, '.claude/settings.local.json'),
      setting: 'env.ANTHROPIC_AUTH_TOKEN',
    },
  });

  expect(ctx.port.sessionRequests).toStrictEqual([]);
  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses a trusted gateway clone whose settings set apiKeyHelper', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));
  writeFileSync(join(ctx.work, '.claude/settings.json'), '{"apiKeyHelper":"echo key"}');

  await $`git add .claude/settings.json`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git commit --quiet -m settings`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.gitEnv).cwd(ctx.work).quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'clone'),
    agent: 'glm',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    trustClonedWorkspace: true,
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'glm',
      target: 'box',
      problem: 'project_settings_conflict',
      file: join(ctx.directory, 'clone', '.claude/settings.json'),
      setting: 'apiKeyHelper',
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses a subscription clone whose settings file is a symlink to an endless device', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));
  symlinkSync('/dev/zero', join(ctx.work, '.claude/settings.json'));

  await $`git add .claude/settings.json`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git commit --quiet -m settings`.env(ctx.gitEnv).cwd(ctx.work).quiet();
  await $`git push --quiet origin main`.env(ctx.gitEnv).cwd(ctx.work).quiet();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.directory, 'clone'),
    agent: 'claude',
    target: 'box',
    workspace: { kind: 'path', path: ctx.work },
    trustClonedWorkspace: true,
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_unreadable',
      file: join(ctx.directory, 'clone', '.claude/settings.json'),
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses a subscription launch in a subfolder whose repository root holds local settings with a credential', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));
  mkdirSync(join(ctx.work, 'sub'));
  writeFileSync(join(ctx.work, '.claude/settings.local.json'), '{"apiKeyHelper":"echo key"}');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.work, 'sub'),
    agent: 'claude',
    target: 'box',
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_conflict',
      file: join(ctx.work, '.claude/settings.local.json'),
      setting: 'apiKeyHelper',
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses a subscription launch in a subfolder whose own local settings set nothing and whose repository root holds local settings with a credential', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));
  mkdirSync(join(ctx.work, 'sub/.claude'), { recursive: true });
  writeFileSync(join(ctx.work, 'sub/.claude/settings.local.json'), '{"outputStyle":"terse"}');
  writeFileSync(join(ctx.work, '.claude/settings.local.json'), '{"apiKeyHelper":"echo key"}');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: join(ctx.work, 'sub'),
    agent: 'claude',
    target: 'box',
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_conflict',
      file: join(ctx.work, '.claude/settings.local.json'),
      setting: 'apiKeyHelper',
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses a subscription launch in a worktree whose main checkout holds local settings with a credential', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));

  const worktree = join(ctx.directory, 'worktree');

  await $`git worktree add --quiet ${worktree}`.env(ctx.gitEnv).cwd(ctx.work).quiet();

  writeFileSync(
    join(ctx.work, '.claude/settings.local.json'),
    '{"env":{"CLAUDE_CODE_USE_VERTEX":"1"}}',
  );

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: worktree,
    agent: 'claude',
    target: 'box',
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_conflict',
      file: join(ctx.work, '.claude/settings.local.json'),
      setting: 'env.CLAUDE_CODE_USE_VERTEX',
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses a launch path whose symlink and parent step resolve to a folder with conflicting settings', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token', 'glm'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    agents: {
      claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } },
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

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
        createGatewayAdapter(getGatewayConfig(config, 'glm'), config, buildMockHostServices()),
      ],
      gitTransports: ['file'],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));
  mkdirSync(join(ctx.work, 'sub'));
  mkdirSync(join(ctx.directory, 'elsewhere'));
  symlinkSync(join(ctx.work, 'sub'), join(ctx.directory, 'elsewhere', 'link'));
  writeFileSync(join(ctx.work, '.claude/settings.json'), '{"env":{"ANTHROPIC_API_KEY":"x"}}');

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: `${join(ctx.directory, 'elsewhere', 'link')}/..`,
    agent: 'claude',
    target: 'box',
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_conflict',
      file: join(ctx.work, '.claude/settings.json'),
      setting: 'env.ANTHROPIC_API_KEY',
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it refuses a subscription launch in an existing folder whose settings file is larger than any settings file', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
    },
    agents: { claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
      ],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));

  // The file is one byte past the 1 MiB that atc reads of a settings file.
  writeFileSync(join(ctx.work, '.claude/settings.json'), `{}${' '.repeat(1_048_575)}`);

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'claude',
    target: 'box',
  });

  await spawn.catch(() => null);

  expect(spawn).rejects.toMatchObject({
    code: 'auth_target_unsupported',
    data: {
      agent: 'claude',
      target: 'box',
      problem: 'project_settings_unreadable',
      file: join(ctx.work, '.claude/settings.json'),
    },
  });

  expect(existsSync(ctx.starts)).toBeFalse();
});

test('it reads every project settings file of a subscription launch in one command on the host', async () => {
  const ctx = await setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['claude-setup-token'],
  });

  ctx.port.createSecret('claude-setup-token', 'custom', [
    { host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' },
  ]);

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
    },
    agents: { claude: { bin: ctx.fakeClaude, auth: { profiles: ['claude'] } } },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-project-settings-daemon-',
    options: () => ({
      adapters: [
        createClaudeAdapter(getAgentEntry(config, 'claude'), config, buildMockHostServices()),
      ],
      targets: [
        { id: 'box', kind: 'imp', options: {}, identity: 'imp:test', provider: ctx.provider },
      ],
      defaultTarget: 'box',
    }),
  });

  mkdirSync(join(ctx.work, '.claude'));
  writeFileSync(join(ctx.work, '.claude/settings.json'), '{"model":"opus"}');
  writeFileSync(join(ctx.work, '.claude/settings.local.json'), '{"theme":"dark"}');

  await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.work,
    agent: 'claude',
    target: 'box',
  });

  expect(ctx.port.calls.filter((call) => call.includes('.claude/settings'))).toHaveLength(1);
});

test('it delivers a message to a Codex session through its App Server and stores the answer', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  writeFileSync(
    join(ctx.stubDir, 'app-server-scenario.json'),
    JSON.stringify({ reply: 'the build passes' }),
  );

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'check the build',
  });

  const answered = await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('answered');

    return read;
  });

  expect(answered).toMatchObject({
    message: sent['message'],
    session: id,
    status: 'answered',
    answer: 'the build passes',
  });

  expect(ctx.readRequests()).toPartiallyContain({
    method: 'turn/start',
    params: {
      threadId: 'thread-1',
      input: [
        {
          type: 'text',
          text: `<atc-message id="${String(sent['message'])}" from="owner" kind="owner">\ncheck the build\n</atc-message>`,
          text_elements: [],
        },
      ],
      clientUserMessageId: sent['message'],
    },
  });
});

test('it keeps the stored message states when a history read fails during recovery', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  writeFileSync(
    join(ctx.stubDir, 'app-server-scenario.json'),
    JSON.stringify({ holdTurns: true, dropOnTurnStart: 2, failTurnsListFrom: 2 }),
  );

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const accepted = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'check the build',
  });

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', {
      message: accepted['message'],
    });

    expect(read['status']).toBe('delivered');
  });

  const taken = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'and the lint',
  });

  await waitFor(() => {
    expect(
      ctx.readRequests().filter((request) => request.method === 'thread/turns/list').length,
    ).toBeGreaterThan(1);
  });

  const first = await ctx.daemon.client.sendRequest('message.get', {
    message: accepted['message'],
  });

  const second = await ctx.daemon.client.sendRequest('message.get', { message: taken['message'] });

  expect(first['status']).toBe('delivered');
  expect(second['status']).toBe('queued');
  expect(ctx.readRequests().filter((request) => request.method === 'turn/start')).toHaveLength(2);
});

test('it resends no accepted message when its turn completes while the connection is set up', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  writeFileSync(
    join(ctx.stubDir, 'app-server-scenario.json'),
    JSON.stringify({
      reply: 'answered once',
      holdTurns: true,
      dropOnTurnStart: 1,
      completeHeldTurnsOnResume: true,
    }),
  );

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'check the build',
  });

  const answered = await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('answered');

    return read;
  });

  expect(answered['answer']).toBe('answered once');
  expect(ctx.readRequests().filter((request) => request.method === 'turn/start')).toHaveLength(1);
  expect(ctx.readRequests().map((request) => request.method)).toContain('thread/resume');
});

test('it starts the terminal against the session App Server on the bridge thread', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const screen = await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.screen', { session: id });

    expect(JSON.stringify(read)).toInclude('FAKE_CODEX_UP');

    return JSON.stringify(read);
  });

  expect(screen).toInclude('resume thread-1 --remote unix://');
});

test('it leaves each message the App Server refuses unanswered and goes on to the next', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  writeFileSync(
    join(ctx.stubDir, 'app-server-scenario.json'),
    JSON.stringify({ rejectTurnStarts: true }),
  );

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  const first = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'check the build',
  });

  const second = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'and the lint',
  });

  const read = await waitFor(async () => {
    const got = await ctx.daemon.client.sendRequest('message.get', { message: second['message'] });

    expect(got['status']).toBe('unanswered');

    return got;
  });

  const earlier = await ctx.daemon.client.sendRequest('message.get', { message: first['message'] });

  expect(read['unansweredReason']).toBe('error');
  expect(earlier['status']).toBe('unanswered');
});

test('it delivers a message to the thread a hook shows the terminal moved to and none to the old one', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  writeFileSync(
    join(ctx.stubDir, 'app-server-scenario.json'),
    JSON.stringify({ reply: 'the lint is clean' }),
  );

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.screen', { session: id });

    expect(JSON.stringify(read)).toInclude('FAKE_CODEX_UP');
  });

  const socket = join(ctx.daemon.directory, 'sessions', id, 'codex', 'codex.sock');

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: 'thread-1' },
  });

  const moved = await startCodexTerminalThread(socket);

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: moved },
  });

  await waitFor(async () => {
    const listed = await ctx.daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({ id, agentSessionID: moved });
  });

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'run the lint',
  });

  const answered = await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('answered');

    return read;
  });

  expect(answered['answer']).toBe('the lint is clean');

  expect(ctx.readRequests().filter((request) => request.method === 'turn/start')).toMatchObject([
    { params: { threadId: moved, clientUserMessageId: sent['message'] } },
  ]);
});

test('it keeps delivering to the thread the terminal moved to when a turn of the old thread ends later', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  writeFileSync(
    join(ctx.stubDir, 'app-server-scenario.json'),
    JSON.stringify({ reply: 'the docs build' }),
  );

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.screen', { session: id });

    expect(JSON.stringify(read)).toInclude('FAKE_CODEX_UP');
  });

  const socket = join(ctx.daemon.directory, 'sessions', id, 'codex', 'codex.sock');

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: 'thread-1' },
  });

  const moved = await startCodexTerminalThread(socket);

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: moved },
  });

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'Stop',
    payload: { session_id: 'thread-1', last_assistant_message: 'the old turn is done' },
  });

  const sent = await ctx.daemon.client.sendRequest('session.message', {
    session: id,
    text: 'build the docs',
  });

  const answered = await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('message.get', { message: sent['message'] });

    expect(read['status']).toBe('answered');

    return read;
  });

  expect(answered['answer']).toBe('the docs build');

  expect(ctx.readRequests().filter((request) => request.method === 'turn/start')).toMatchObject([
    { params: { threadId: moved, clientUserMessageId: sent['message'] } },
  ]);

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({ id, agentSessionID: moved });
});

test('it raises no attention for an approval a turn of the old thread asks for after the terminal moved', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const codex = createCodexAdapter(
    getAgentEntry(
      parseConfig([CODEX_PLUGIN], { agents: { codex: { bin, appServer: true } } }),
      'codex',
    ),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapter: codex }) });

  const ctx = {
    daemon,
    stubDir: temporaryDirectory.path,
    readRequests: () =>
      readFileSync(join(temporaryDirectory.path, 'app-server-requests.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) =>
          z.object({ method: z.string(), params: z.unknown() }).parse(JSON.parse(line)),
        ),
  };

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  await waitFor(async () => {
    const read = await ctx.daemon.client.sendRequest('session.screen', { session: id });

    expect(JSON.stringify(read)).toInclude('FAKE_CODEX_UP');
  });

  const socket = join(ctx.daemon.directory, 'sessions', id, 'codex', 'codex.sock');

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: 'thread-1' },
  });

  const moved = await startCodexTerminalThread(socket);

  await ctx.daemon.sendHookLines({
    atcId: id,
    event: 'SessionStart',
    payload: { session_id: moved },
  });

  await ctx.daemon.sendHookLines(
    {
      atcId: id,
      event: 'PermissionRequest',
      payload: { session_id: 'thread-1', tool_name: 'shell' },
    },
    {
      atcId: id,
      event: 'Stop',
      payload: { session_id: 'thread-1', last_assistant_message: 'the old turn is done' },
    },
  );

  const listed = await ctx.daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({
    id,
    agentSessionID: moved,
    state: 'working',
    lastMsg: 'started',
  });
});
