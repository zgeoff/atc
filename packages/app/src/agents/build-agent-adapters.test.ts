import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '@atc/config';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { getString } from '@atc/core/test-utils/get-string';
import type { RestoreSettled } from '@atc/daemon';
import { createLocalPTYProvider } from '@atc/execution-local';
import { buildHookSettingsPath } from '@atc/harness-claude';
import { createStubRecordingClaude } from '@atc/harness-claude/test-utils/create-stub-recording-claude';
import { createStubAppServerCodex } from '@atc/harness-codex/test-utils/create-stub-app-server-codex';
import { startCodexTerminalThread } from '@atc/harness-codex/test-utils/start-codex-terminal-thread';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { createStateStore } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { SHIPPED_HARNESS_PLUGINS } from '../plugins/shipped-harness-plugins';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { buildAgentAdapters } from './build-agent-adapters';

function setupTest() {
  const temporaryDirectory = createTempDir('agent-adapters-');
  const settles: RestoreSettled[] = [];

  return {
    directory: temporaryDirectory.path,
    settles,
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
        ],
        defaultTarget: 'local',
        onRestoreSettled: (settled: RestoreSettled) => {
          settles.push(settled);
        },
      };
    },
  };
}

test('it builds two claude adapters with distinct ids and spawn plans from one registry', () => {
  const ctx = setupTest();

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: {
      claude: { bin: 'one', args: ['--a'] },
      'claude-b': { kind: 'claude', bin: 'two', args: ['--b'] },
    },
  });

  const [first, second] = buildAgentAdapters(config, buildMockHostServices(), {
    stateDir: join(ctx.directory, 'state'),
    homeDir: join(ctx.directory, 'home'),
    bridgeTarget: join(ctx.directory, 'atc-bridge'),
  });

  invariant(
    first?.profile?.kind === 'claude' && second?.profile?.kind === 'claude',
    'expected two claude adapters',
  );

  const firstPlan = first.planSpawn?.({ prompt: '', resume: false });
  const secondPlan = second.planSpawn?.({ prompt: '', resume: false });

  expect(first.id).toBe('claude');
  expect(second.id).toBe('claude-b');

  expect(firstPlan).toStrictEqual({
    bin: 'one',
    args: [
      '--a',
      '--settings',
      buildHookSettingsPath(join(ctx.directory, 'state'), 'claude'),
      '--plugin-dir',
      join(ctx.directory, 'atc-bridge'),
    ],
  });

  expect(secondPlan).toStrictEqual({
    bin: 'two',
    args: [
      '--b',
      '--settings',
      buildHookSettingsPath(join(ctx.directory, 'state'), 'claude-b'),
      '--plugin-dir',
      join(ctx.directory, 'atc-bridge'),
    ],
  });
});

test('it hands a gateway entry the settings folder, home and mod folder it is given', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'home', '.claude'), { recursive: true });

  writeFileSync(
    join(ctx.directory, 'home', '.claude', 'settings.json'),
    JSON.stringify({ statusLine: { type: 'command', command: 'mine', padding: 3 } }),
  );

  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { zai: { kind: 'claude', bin: 'gw', baseURL: 'https://api.z.ai/api/anthropic' } },
  });

  const [gateway] = buildAgentAdapters(
    config,
    buildMockHostServices({ atcArgv: ['/opt/atc/bin/atc'] }),

    {
      stateDir: join(ctx.directory, 'state'),
      homeDir: join(ctx.directory, 'home'),
      bridgeTarget: join(ctx.directory, 'atc-bridge'),
    },
  );

  invariant(gateway?.profile?.kind === 'gateway', 'expected a gateway adapter');

  const plan = gateway.planSpawn?.({ prompt: '', resume: false });
  const settingsPath = buildHookSettingsPath(join(ctx.directory, 'state'), 'zai');
  const settings: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));

  expect(plan).toStrictEqual({
    bin: 'gw',
    args: ['--settings', settingsPath, '--plugin-dir', join(ctx.directory, 'atc-bridge')],
  });

  expect(settings).toStrictEqual({
    hooks: {
      SessionStart: [
        {
          hooks: [
            {
              type: 'command',
              command: `"/opt/atc/bin/atc" hook-report --agent='zai'`,
              timeout: 30,
            },
          ],
        },
        {
          hooks: [
            { type: 'command', command: expect.stringContaining('CLAUDE_ENV_FILE'), timeout: 5 },
          ],
        },
      ],
      Notification: [
        {
          hooks: [
            {
              type: 'command',
              command: `"/opt/atc/bin/atc" hook-report --agent='zai'`,
              timeout: 5,
            },
          ],
        },
      ],
      Stop: [
        {
          hooks: [
            {
              type: 'command',
              command: `"/opt/atc/bin/atc" hook-report --agent='zai'`,
              timeout: 5,
            },
          ],
        },
      ],
      StopFailure: [
        {
          hooks: [
            {
              type: 'command',
              command: `"/opt/atc/bin/atc" hook-report --agent='zai'`,
              timeout: 5,
            },
          ],
        },
      ],
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: 'command',
              command: `"/opt/atc/bin/atc" hook-report --agent='zai'`,
              timeout: 5,
            },
          ],
        },
      ],
      SessionEnd: [
        {
          hooks: [
            {
              type: 'command',
              command: `"/opt/atc/bin/atc" hook-report --agent='zai'`,
              timeout: 5,
            },
          ],
        },
      ],
    },
    statusLine: {
      type: 'command',
      command: `"/opt/atc/bin/atc" statusline --agent='zai'`,
      padding: 3,
    },
    env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' },
  });
});

test.each([
  ['claude', 'HTTPS_PROXY'],
  ['codex', 'HTTPS_PROXY'],
  ['claude', 'NODE_EXTRA_CA_CERTS'],
  ['codex', 'NODE_EXTRA_CA_CERTS'],
])('it leaves out a %s entry with auth whose env sets %s', (agent, variable) => {
  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    authProfiles: {
      claude: {
        secret: 'claude-subscription',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      codex: {
        secret: 'codex-chatgpt',
        kind: 'oauth',
        host: 'chatgpt.com',
        header: 'authorization',
        scheme: 'bearer',
      },
    },
    agents: { [agent]: { auth: { profiles: [agent] }, env: { [variable]: 'set-by-hand' } } },
  });

  expect({ agents: config.agents, problems: config.agentErrors }).toStrictEqual({
    agents: [],
    problems: [
      `agents.${agent}: env must not set ${variable}, which would override or route around the subscription sign-in`,
    ],
  });
});

test("it passes each session's hook state back for that session alone, starting each at none", async () => {
  const seen: { readonly session: unknown; readonly previous: unknown }[] = [];

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-hook-agent-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planHookEvents: (event, previous) => {
          seen.push({ session: event.atcId, previous });

          const read: readonly unknown[] = Array.isArray(previous) ? previous : [];

          return {
            events: [{ kind: 'heartbeat' }],
            next: [...read, event.event],
          };
        },
      }),
    }),
  });

  const first = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'a',
  });

  const second = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    name: 'b',
  });

  const firstID = getRecord(first, 'session')['id'];
  const secondID = getRecord(second, 'session')['id'];

  await daemon.sendHookLines(
    { atcId: firstID, event: 'SessionStart', payload: {} },
    { atcId: secondID, event: 'SessionStart', payload: {} },
    { atcId: firstID, event: 'UserPromptSubmit', payload: {} },
    { atcId: secondID, event: 'Stop', payload: {} },
    { atcId: firstID, event: 'Stop', payload: {} },
  );

  await waitFor(() => {
    expect(seen).toHaveLength(5);
  });

  expect(seen).toStrictEqual([
    { session: firstID, previous: undefined },
    { session: secondID, previous: undefined },
    { session: firstID, previous: ['SessionStart'] },
    { session: secondID, previous: ['SessionStart'] },
    { session: firstID, previous: ['SessionStart', 'UserPromptSubmit'] },
  ]);
});

test('it accepts a hook line carrying the kind for a second codex entry', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-hook-agent-',
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            codex: { bin: 'sleep', args: ['30'] },
            'codex-fast': { kind: 'codex', bin: 'sleep', args: ['30'] },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'codex-fast',
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  await daemon.sendHookLines({
    atcId: sessionID,
    agent: 'codex',
    event: 'SessionStart',
    payload: { session_id: 'codex-sid-1' },
  });

  const resumed = await waitFor(async () => {
    const answer = await daemon.client.sendRequest('session.resumeCommand', {
      session: sessionID,
    });

    expect(answer['command']).toInclude('codex-sid-1');

    return answer;
  });

  expect(resumed).toStrictEqual({
    command: `cd '${daemon.directory}' && codex resume codex-sid-1`,
  });
});

test('it drops a hook line carrying the entry id for a codex entry', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-hook-agent-',
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            codex: { bin: 'sleep', args: ['30'] },
            'codex-fast': { kind: 'codex', bin: 'sleep', args: ['30'] },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'codex-fast',
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  await daemon.sendHookLines(
    {
      atcId: sessionID,
      agent: 'codex-fast',
      event: 'SessionStart',
      payload: { session_id: 'dropped-sid' },
    },
    {
      atcId: sessionID,
      agent: 'codex',
      event: 'PermissionRequest',
      payload: { tool_name: 'sentinel' },
    },
  );

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(JSON.stringify(listed)).toInclude('waiting for approval: sentinel');
  });

  const resumed = await daemon.client.sendRequest('session.resumeCommand', {
    session: sessionID,
  });

  expect(resumed).toStrictEqual({ command: `cd '${daemon.directory}' && codex resume` });
});

test('it drops a hook line from another agent at a claude session', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-hook-agent-',
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            codex: { bin: 'sleep', args: ['30'] },
            claude: { bin: 'bash', args: ['-c', 'sleep 30'] },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  await daemon.sendHookLines(
    {
      atcId: sessionID,
      agent: 'codex',
      event: 'SessionStart',
      payload: { session_id: 'nested-codex' },
    },
    {
      atcId: sessionID,
      agent: 'claude',
      event: 'Notification',
      payload: { message: 'sentinel', notification_type: 'permission_prompt' },
    },
  );

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(JSON.stringify(listed)).toInclude('sentinel');
  });

  const resumed = await daemon.client.sendRequest('session.resumeCommand', {
    session: sessionID,
  });

  expect(resumed).toStrictEqual({ command: `cd '${daemon.directory}' && bash --resume` });
});

test('it lists an agent atc has no code for with the kind and label its adapter declares', async () => {
  const acme = buildMockAgentAdapter({
    id: 'acme',
    profile: {
      label: 'Acme Agent',
      kind: 'acme-cli',
      bin: 'sleep',
      models: null,
      spawnOptions: {
        model: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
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
  });

  const daemon = await startTestDaemon({
    options: () => ({ adapter: acme, adapters: [acme] }),
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['agents']).toStrictEqual([
    {
      id: 'acme',
      label: 'Acme Agent',
      kind: 'acme-cli',
      installed: true,
      brokerAuth: false,
      brokerRequired: false,
      spawnTargets: ['local'],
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
          supported: true,
          available: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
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

test('it lists an adapter without a profile under its own id as its kind', async () => {
  const bare = buildMockAgentAdapter({ id: 'bare' });

  const daemon = await startTestDaemon({
    options: () => ({ adapter: bare, adapters: [bare] }),
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['agents']).toStrictEqual([
    {
      id: 'bare',
      label: 'bare',
      kind: 'bare',
      installed: false,
      brokerAuth: false,
      brokerRequired: false,
      spawnTargets: [],
      capabilities: {
        spawn: false,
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

test('it spawns a session under an agent atc has no code for', async () => {
  const acme = buildMockAgentAdapter({
    id: 'acme',
    profile: {
      label: 'Acme Agent',
      kind: 'acme-cli',
      bin: 'sleep',
      models: null,
      spawnOptions: {
        model: {
          supported: true,
          values: null,
          examples: [],
          default: null,
          backendEffect: 'applied',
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
  });

  const daemon = await startTestDaemon({
    options: () => ({ adapter: acme, adapters: [acme] }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'acme',
    model: 'acme-large',
    cols: 80,
    rows: 24,
  });

  expect(spawned['session']).toMatchObject({ agent: 'acme', alive: true });
});

test('it spawns two claude entries each with its own args and settings file', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-agent-registry-',
    options: (paths) => {
      const parsed = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        agents: {
          claude: { bin: createStubRecordingClaude(join(paths.directory, 'a')), args: ['--a'] },
          'claude-b': {
            kind: 'claude',
            bin: createStubRecordingClaude(join(paths.directory, 'b')),
            args: ['--b'],
            env: { FROM_ENTRY: '1' },
            settings: { outputStyle: 'registry-marker', env: { FROM_SETTINGS: '1' } },
          },
        },
      });

      return {
        adapters: buildAgentAdapters(parsed, buildMockHostServices(), {
          stateDir: join(paths.directory, 'state'),
          homeDir: join(paths.directory, 'home'),
          bridgeTarget: join(paths.directory, 'atc-bridge'),
        }),
        defaultAgent: parsed.defaultAgent,
      };
    },
  });

  const first = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    cols: 80,
    rows: 24,
  });

  const second = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude-b',
    cols: 80,
    rows: 24,
  });

  const firstArgv = await waitFor(() => {
    const log = readFileSync(join(daemon.directory, 'a', 'claude-starts.log'), 'utf8');

    expect(log).toEndWith('\n\n');

    return log.split('\n');
  });

  const secondArgv = await waitFor(() => {
    const log = readFileSync(join(daemon.directory, 'b', 'claude-starts.log'), 'utf8');

    expect(log).toEndWith('\n\n');

    return log.split('\n');
  });

  const firstFile = firstArgv[firstArgv.indexOf('--settings') + 1] ?? '';
  const secondFile = secondArgv[secondArgv.indexOf('--settings') + 1] ?? '';
  const firstSettings: unknown = JSON.parse(readFileSync(firstFile, 'utf8'));
  const secondSettings: unknown = JSON.parse(readFileSync(secondFile, 'utf8'));

  expect(first['session']).toMatchObject({ agent: 'claude' });
  expect(second['session']).toMatchObject({ agent: 'claude-b' });
  expect(firstArgv[0]).toBe('--a');
  expect(secondArgv[0]).toBe('--b');
  expect(firstFile).toBe(buildHookSettingsPath(join(daemon.directory, 'state'), 'claude'));
  expect(secondFile).toBe(buildHookSettingsPath(join(daemon.directory, 'state'), 'claude-b'));

  expect(secondSettings).toMatchObject({
    outputStyle: 'registry-marker',
    env: { FROM_ENTRY: '1', FROM_SETTINGS: '1' },
  });

  expect(firstSettings).not.toHaveProperty('outputStyle');
});

test('it lists no agent and defaults spawns to claude for an empty registry', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-agent-registry-',
    options: () => {
      const parsed = parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: {} });

      return {
        adapters: buildAgentAdapters(parsed, buildMockHostServices()),
        defaultAgent: parsed.defaultAgent,
      };
    },
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['agents']).toStrictEqual([]);
  expect(listed['spawnDefaults']).toMatchObject({ agent: 'claude' });
});

test('it refuses a spawn for an empty registry', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-agent-registry-',
    options: () => {
      const parsed = parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: {} });

      return {
        adapters: buildAgentAdapters(parsed, buildMockHostServices()),
        defaultAgent: parsed.defaultAgent,
      };
    },
  });

  expect(
    daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 80, rows: 24 }),
  ).rejects.toMatchObject({
    code: 'unsupported',
    message: "no adapter for agent 'claude'",
  });
});

test('it defaults spawns to the first entry when the registry holds no claude', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-agent-registry-',
    options: (paths) => {
      const parsed = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        agents: {
          'claude-b': {
            kind: 'claude',
            bin: createStubRecordingClaude(paths.directory),
            args: ['--b'],
          },
        },
      });

      return {
        adapters: buildAgentAdapters(parsed, buildMockHostServices()),
        defaultAgent: parsed.defaultAgent,
      };
    },
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed['spawnDefaults']).toMatchObject({ agent: 'claude-b' });
});

test('it spawns the first entry when the registry holds no claude and the spawn names none', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-agent-registry-',
    options: (paths) => {
      const parsed = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        agents: {
          'claude-b': {
            kind: 'claude',
            bin: createStubRecordingClaude(paths.directory),
            args: ['--b'],
          },
        },
      });

      return {
        adapters: buildAgentAdapters(parsed, buildMockHostServices()),
        defaultAgent: parsed.defaultAgent,
      };
    },
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  expect(spawned['session']).toMatchObject({ agent: 'claude-b' });
});

test('it lists each registered agent with what it can do and the host it runs on', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            claude: { kind: 'claude', bin: 'sh' },
            grok: { kind: 'grok', bin: 'sh' },
            codex: { kind: 'codex', bin: join(paths.directory, 'missing', 'codex') },
            zai: {
              kind: 'claude',
              bin: 'sh',
              label: 'GLM (z.ai)',
              baseURL: 'https://api.z.ai/api/anthropic',
              apiKeyHelper: 'op read op://vault/zai/key',
              env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.6' },
            },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(listed).toStrictEqual({
    daemon: {
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch,
      build: 'atc/test-build',
    },
    agents: [
      {
        id: 'claude',
        label: 'Claude',
        kind: 'claude',
        installed: true,
        brokerAuth: false,
        brokerRequired: false,
        spawnTargets: ['local'],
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
            available: true,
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
          },
          effort: {
            supported: true,
            available: true,
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: 'Passed as --effort. Which levels a session honours depends on its model.',
          },
          pluginDirs: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Each folder passed as --plugin-dir, after the folders the agent's config sets. An absolute path or one that starts with ~/ on the daemon's machine, without a .. segment; a path that does not exist or is not a folder, or a remote target, refuses the spawn.",
          },
          tools: {
            supported: true,
            available: true,
            values: null,
            examples: [
              { value: 'Read', resolvesTo: null },
              { value: 'Edit', resolvesTo: null },
              { value: 'Bash', resolvesTo: null },
            ],
            default: null,
            backendEffect: 'applied',
            note: "Claude's built-in tool names, the whole inventory, passed as --tools in a terminal and as the SDK's tools in a headless turn.",
          },
          skills: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Skill folders on the daemon's machine, each holding a SKILL.md. atc copies them into a plugin folder of the session's own, after the agent's own skills, and passes it as --plugin-dir.",
          },
          permissionMode: {
            supported: true,
            available: true,
            values: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Passed as --permission-mode, in place of any in the agent's args.",
          },
          outputSchema: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: expect.any(String),
          },
        },
      },
      {
        id: 'grok',
        label: 'Grok',
        kind: 'grok',
        installed: true,
        brokerAuth: false,
        brokerRequired: false,
        spawnTargets: ['local'],
        capabilities: {
          spawn: true,
          headless: true,
          readTranscript: false,
          message: false,
          attach: true,
          screen: true,
          input: true,
        },
        models: null,
        spawnOptions: {
          model: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: 'A model id that grok models lists, passed as -m.',
          },
          effort: {
            supported: true,
            available: true,
            values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: 'Passed as --reasoning-effort; only a model with reasoning effort honours it.',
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
            supported: true,
            available: true,
            values: null,
            examples: [
              { value: 'read_file', resolvesTo: null },
              { value: 'search_replace', resolvesTo: null },
              { value: 'run_terminal_cmd', resolvesTo: null },
            ],
            default: null,
            backendEffect: 'applied',
            note: "Grok's built-in tool names, the whole inventory, passed as --tools.",
          },
          skills: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Skill folders on the daemon's machine, each holding a SKILL.md. atc copies them into the skills folder of a Grok home of the session's own, beside the owner's skills.",
          },
          permissionMode: {
            supported: true,
            available: true,
            values: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Passed as --permission-mode, in place of any in the agent's args.",
          },
          outputSchema: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: expect.any(String),
          },
        },
      },
      {
        id: 'codex',
        label: 'Codex',
        kind: 'codex',
        installed: false,
        brokerAuth: false,
        brokerRequired: false,
        spawnTargets: [],
        capabilities: {
          spawn: false,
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
            supported: true,
            available: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: 'A model name, passed as -m.',
          },
          effort: {
            supported: true,
            available: false,
            values: null,
            examples: [
              { value: 'low', resolvesTo: null },
              { value: 'medium', resolvesTo: null },
              { value: 'high', resolvesTo: null },
            ],
            default: null,
            backendEffect: 'applied',
            note: "A reasoning effort the session's model advertises, passed as -c model_reasoning_effort.",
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
            supported: true,
            available: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Skill folders on the daemon's machine, each holding a SKILL.md. atc copies them into the skills folder of a Codex home of the session's own, beside the owner's skills.",
          },
          permissionMode: {
            supported: true,
            available: false,
            values: ['default', 'bypassPermissions'],
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: 'bypassPermissions passes --dangerously-bypass-approvals-and-sandbox; default runs Codex with its own approvals and sandbox.',
          },
          outputSchema: {
            supported: true,
            available: false,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: expect.any(String),
          },
        },
      },
      {
        id: 'zai',
        label: 'GLM (z.ai)',
        kind: 'gateway',
        installed: true,
        brokerAuth: false,
        brokerRequired: false,
        spawnTargets: ['local'],
        capabilities: {
          spawn: true,
          headless: true,
          readTranscript: true,
          message: true,
          attach: true,
          screen: true,
          input: true,
        },
        models: { opus: 'glm-4.6' },
        spawnOptions: {
          model: {
            supported: true,
            available: true,
            values: null,
            examples: [{ value: 'opus', resolvesTo: 'glm-4.6' }],
            default: null,
            backendEffect: 'applied',
            note: "A tier alias the gateway's env maps, or a model name the provider accepts, passed as --model.",
          },
          effort: {
            supported: true,
            available: true,
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
            examples: [],
            default: null,
            backendEffect: 'unverified',
            note: "Passed as --effort; the gateway's provider may ignore it.",
          },
          pluginDirs: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Each folder passed as --plugin-dir, after the folders the agent's config sets. An absolute path or one that starts with ~/ on the daemon's machine, without a .. segment; a path that does not exist or is not a folder, or a remote target, refuses the spawn.",
          },
          tools: {
            supported: true,
            available: true,
            values: null,
            examples: [
              { value: 'Read', resolvesTo: null },
              { value: 'Edit', resolvesTo: null },
              { value: 'Bash', resolvesTo: null },
            ],
            default: null,
            backendEffect: 'applied',
            note: "Claude's built-in tool names, the whole inventory, passed as --tools in a terminal and as the SDK's tools in a headless turn.",
          },
          skills: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Skill folders on the daemon's machine, each holding a SKILL.md. atc copies them into a plugin folder of the session's own, after the agent's own skills, and passes it as --plugin-dir.",
          },
          permissionMode: {
            supported: true,
            available: true,
            values: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: "Passed as --permission-mode, in place of any in the agent's args.",
          },
          outputSchema: {
            supported: true,
            available: true,
            values: null,
            examples: [],
            default: null,
            backendEffect: 'applied',
            note: expect.any(String),
          },
        },
      },
    ],
    targets: [
      {
        id: 'local',
        provider: 'local-pty',
        identity: 'local-pty:44136fa355b3678a',
        available: true,
        remote: false,
        default: true,
        capabilities: {
          spawn: true,
          attach: true,
          input: true,
          resize: true,
          kill: true,
          transfer: true,
          run: true,
          headless: true,
          suspend: false,
          destroy: false,
          relay: false,
        },
        brokerAuth: false,
      },
    ],
    spawnDefaults: { agent: 'claude', target: 'local' },
    configRevision: expect.stringMatching(/^[\da-f]{16}$/u),
    targetErrors: [],
    sources: [],
  });
});

test("it keeps a gateway's env values, helper, and base URL out of the agent list", async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            claude: { kind: 'claude', bin: 'sh' },
            zai: {
              kind: 'claude',
              bin: 'sh',
              label: 'GLM (z.ai)',
              baseURL: 'https://api.z.ai/api/anthropic',
              apiKeyHelper: 'op read op://vault/zai/key',
              env: {
                ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.6',
                ANTHROPIC_AUTH_TOKEN: 'sk-zai-secret',
                API_TIMEOUT_MS: '600000',
              },
            },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const answer = await daemon.client.sendRequest('agents.list');

  const listed = JSON.stringify(answer);

  expect(answer['agents']).toPartiallyContain({ id: 'zai', label: 'GLM (z.ai)', kind: 'gateway' });
  expect(listed).not.toInclude('sk-zai-secret');
  expect(listed).not.toInclude('ANTHROPIC_AUTH_TOKEN');
  expect(listed).not.toInclude('600000');
  expect(listed).not.toInclude('op read');
  expect(listed).not.toInclude('api.z.ai');
});

test('it refuses a registered agent whose binary is missing before spawning anything', async () => {
  const daemon = await startTestDaemon({
    options: (paths) => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            claude: { kind: 'claude', bin: 'sh' },
            codex: { kind: 'codex', bin: join(paths.directory, 'missing', 'codex') },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'codex',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({
    code: 'unsupported',
    message: "agent 'codex' is registered but not installed on this host",
  });

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it lists only the agents the daemon registered', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { bin: 'sh' } } }),
        buildMockHostServices(),
      ),
    }),
  });

  const listed = await daemon.client.sendRequest('agents.list');

  expect(getRecords(listed, 'agents').map((agent) => agent['id'])).toStrictEqual(['claude']);
});

test('it refuses to spawn an agent id the daemon never registered', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { kind: 'claude', bin: 'sh' } } }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'gemini',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({ code: 'unsupported' });
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a model shaped like a flag before spawning anything', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { kind: 'claude', bin: 'sh' } } }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    model: '--dangerously-skip-permissions',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({ code: 'bad_args' });
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a gateway effort outside the levels the CLI accepts', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            claude: { kind: 'claude', bin: 'sh' },
            zai: {
              kind: 'claude',
              bin: 'sh',
              label: 'GLM (z.ai)',
              baseURL: 'https://api.z.ai/api/anthropic',
              apiKeyHelper: 'op read op://vault/zai/key',
              env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.6' },
            },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'zai',
    effort: 'ultra',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({ code: 'unsupported_operation' });
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses an effort level the agent does not take', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: { claude: { kind: 'claude', bin: 'sh' }, grok: { kind: 'grok', bin: 'sh' } },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'grok',
    effort: 'ultra',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({
    code: 'unsupported_operation',
    message: "agent 'grok' takes effort none, minimal, low, medium, high, xhigh, max; got 'ultra'",
  });

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a permission mode the harness does not honour as an unsupported operation', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: { claude: { kind: 'claude', bin: 'sh' }, codex: { kind: 'codex', bin: 'sh' } },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'codex',
    permissionMode: 'plan',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({
    code: 'unsupported_operation',
    message:
      "agent 'codex' can't run under permission mode plan; it honours default, bypassPermissions",
  });

  expect(listed).toStrictEqual({ sessions: [] });
});

test('it refuses a model that is not a string', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { kind: 'claude', bin: 'sh' } } }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawn = daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, model: 7 });

  expect(spawn).rejects.toMatchObject({
    code: 'bad_args',
    message: 'session.spawn model must be a string',
  });
});

test('it answers a spawn with the model it was spawned with', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            claude: { kind: 'claude', bin: 'sh' },
            zai: {
              kind: 'claude',
              bin: 'sh',
              label: 'GLM (z.ai)',
              baseURL: 'https://api.z.ai/api/anthropic',
              apiKeyHelper: 'op read op://vault/zai/key',
              env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.6' },
            },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'zai',
    model: 'opus',
    cols: 80,
    rows: 24,
  });

  expect(spawned['session']).toMatchObject({ agent: 'zai', model: 'opus' });
});

test('it lists a spawned session with the model it was spawned with', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            claude: { kind: 'claude', bin: 'sh' },
            zai: {
              kind: 'claude',
              bin: 'sh',
              label: 'GLM (z.ai)',
              baseURL: 'https://api.z.ai/api/anthropic',
              apiKeyHelper: 'op read op://vault/zai/key',
              env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-4.6' },
            },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'zai',
    model: 'opus',
    cols: 80,
    rows: 24,
  });

  const list = await daemon.client.sendRequest('session.list');

  expect(list).toMatchObject({ sessions: [{ agent: 'zai', model: 'opus' }] });
});

test('it lists a spawned session without a model key when it runs the default', async () => {
  const daemon = await startTestDaemon({
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { claude: { kind: 'claude', bin: 'sh' } } }),
        buildMockHostServices(),
      ),
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, cols: 80, rows: 24 });

  const list = await daemon.client.sendRequest('session.list');

  expect(list).toStrictEqual({ sessions: [expect.toBeObject()] });
  expect(list).toStrictEqual({ sessions: [expect.not.toContainKey('model')] });
});

test('it delivers a message to a Codex session through its App Server and stores the answer', async () => {
  const temporaryDirectory = createTempDir('atc-codex-app-server-');
  const bin = createStubAppServerCodex(temporaryDirectory.path);

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

  const adapters = buildAgentAdapters(
    parseConfig(SHIPPED_HARNESS_PLUGINS, { agents: { codex: { bin, appServer: true } } }),
    buildMockHostServices(),
  );

  const daemon = await startTestDaemon({ options: () => ({ adapters }) });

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

test('it refuses a local spawn of a gateway with auth and starts no harness', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({ options: () => ctx.buildGatewayOptions() });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'local',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({ code: 'auth_target_unsupported' });
  expect(listed).toStrictEqual({ sessions: [] });
  expect(existsSync(ctx.marker)).toBeFalse();
});

test('it starts the harness of a gateway without auth on a local spawn', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({ options: () => ctx.buildGatewayOptions() });

  await daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'zai',
    target: 'local',
  });

  await waitFor(() => {
    expect(existsSync(ctx.marker)).toBeTrue();
  });
});

test('it refuses a local spawn that resumes a session of a gateway with auth and starts no harness', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({ options: () => ctx.buildGatewayOptions() });

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: ctx.directory,
    agent: 'glm',
    target: 'local',
    resume: 'a1',
  });

  await Promise.allSettled([spawn]);

  const listed = await daemon.client.sendRequest('session.list');

  expect(spawn).rejects.toMatchObject({ code: 'auth_target_unsupported' });
  expect(listed).toStrictEqual({ sessions: [] });
  expect(existsSync(ctx.marker)).toBeFalse();
});

test('it refuses to adopt a restored local session of a gateway with auth and starts no harness', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({ options: () => ctx.buildGatewayOptions() });

  const transcriptPath = join(ctx.directory, 'transcript.jsonl');

  writeFileSync(transcriptPath, '');

  // The stored fleet is read when the daemon starts, so it is written while
  // the daemon is stopped.
  await daemon.stop();

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await store.writeFleet([
    buildMockFleetEntry({
      sessionID: toSessionID('s1'),
      cwd: ctx.directory,
      agent: 'glm',
      exited: true,
      transcriptPath,
      target: 'local',
      targetIdentity: 'local-pty:test',
    }),
  ]);

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const adopt = daemon.client.sendRequest('session.adopt', { session: 's1' });

  await Promise.allSettled([adopt]);

  expect(adopt).rejects.toMatchObject({ code: 'auth_target_unsupported' });
  expect(existsSync(ctx.marker)).toBeFalse();
});

test('it restores a local session of a gateway with auth without starting its harness', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({ options: () => ctx.buildGatewayOptions() });

  const transcriptPath = join(ctx.directory, 'transcript.jsonl');

  writeFileSync(transcriptPath, '');

  // The stored fleet is read when the daemon starts, so it is written while
  // the daemon is stopped.
  await daemon.stop();

  const store = await createStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await store.writeFleet([
    buildMockFleetEntry({
      cwd: ctx.directory,
      agent: 'glm',
      target: 'local',
      targetIdentity: 'local-pty:test',
      transcriptPath,
    }),
  ]);

  await daemon.restart();
  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(() => {
    expect(ctx.settles).toHaveLength(1);
  });

  expect(ctx.settles).toStrictEqual([{ restored: 1, outcome: 'finished' }]);
  expect(existsSync(ctx.marker)).toBeFalse();
});

test("it gives a pi agent the store's transcript read", () => {
  const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
    agents: { pi: { kind: 'pi', model: 'anthropic/claude-test' } },
  });

  const row = {
    thread: 'main',
    role: 'user' as const,
    at: 7,
    blocks: [{ type: 'text' as const, text: 'Write the notes.' }],
    truncated: false,
  };

  const [pi] = buildAgentAdapters(config, buildMockHostServices(), {
    readPiTranscript: (session) => {
      const rows = session === toSessionID('s-pi') ? [row] : [];

      return Promise.resolve(rows);
    },
  });

  expect(pi?.readTranscript?.(toSessionID('s-pi'))).resolves.toStrictEqual([row]);
});
