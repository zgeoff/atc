import { expect, test } from 'bun:test';
import { collectAuthProfiles, parseConfig } from '@atc/config';
import { getRecord } from '@atc/core/test-utils/get-record';
import invariant from 'tiny-invariant';
import { collectLegacyAgents } from '../agents/collect-legacy-agents';
import { SHIPPED_HARNESS_PLUGINS } from '../plugins/shipped-harness-plugins';
import { buildMigratedConfig } from './build-migrated-config';

test('it replaces the old agent keys with agents and the old source keys with sources, each at the position of the first one', () => {
  const result = buildMigratedConfig(
    {
      leader: 'ctrl-a',
      claudeBin: '/opt/claude',
      dirs: { roots: ['/w'] },
      grokArgs: ['--yolo'],
    },
    [],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify(
      {
        leader: 'ctrl-a',
        agents: {
          claude: { bin: '/opt/claude' },
          grok: { args: ['--yolo'] },
          codex: {},
        },
        sources: { dirs: { roots: ['/w'] }, github: {}, git: {} },
      },
      null,
      2,
    )}\n`,
    notes: [],
  });
});

test('it appends agents when the file sets no old key', () => {
  expect(buildMigratedConfig({ leader: 'ctrl-a' }, [])).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify({ leader: 'ctrl-a', agents: { claude: {}, grok: {}, codex: {} } }, null, 2)}\n`,
    notes: [],
  });
});

test('it writes a gateway that inherited the claude bin and args with them', () => {
  const result = buildMigratedConfig(
    {
      claudeBin: '/opt/claude',
      claudeArgs: ['--verbose'],
      gateways: { zai: { baseURL: 'https://api.z.ai/api/anthropic', label: 'GLM', mark: 'x' } },
    },
    [],
  );

  invariant(result.kind === 'migrated', 'expected a migrated config');

  const migrated: unknown = JSON.parse(result.text);

  expect(getRecord(getRecord({ migrated }, 'migrated'), 'agents')['zai']).toStrictEqual({
    kind: 'claude',
    label: 'GLM',
    mark: 'x',
    bin: '/opt/claude',
    args: ['--verbose'],
    baseURL: 'https://api.z.ai/api/anthropic',
  });
});

test('it keeps a gateway and a profile that hold the deprecated placeholder, written with the current one', () => {
  const result = buildMigratedConfig(
    {
      authProfiles: {
        glm: {
          secret: 'glm',
          host: 'api.z.ai',
          header: 'authorization',
          scheme: 'bearer',
          env: { GLM_TOKEN: 'old-broker-placeholder' },
        },
      },
      gateways: {
        zai: {
          baseURL: 'https://api.z.ai/api/anthropic',
          auth: {
            profiles: ['glm'],
            placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'old-broker-placeholder' },
          },
        },
      },
    },
    ['old-broker-placeholder'],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify(
      {
        authProfiles: {
          glm: {
            secret: 'glm',
            host: 'api.z.ai',
            header: 'authorization',
            scheme: 'bearer',
            env: { GLM_TOKEN: 'broker-placeholder' },
          },
        },
        agents: {
          claude: {},
          grok: {},
          codex: {},
          zai: {
            kind: 'claude',
            baseURL: 'https://api.z.ai/api/anthropic',
            auth: {
              profiles: ['glm'],
              placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
            },
          },
        },
      },
      null,
      2,
    )}\n`,
    notes: [],
  });
});

test('it leaves out a dropped gateway and notes the reason without a value', () => {
  const result = buildMigratedConfig(
    {
      authProfiles: {
        glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'basic' },
      },
      gateways: {
        noURL: { label: 'x' },
        claude: { baseURL: 'https://one.example.com' },
        '': { baseURL: 'https://two.example.com' },
        glm: { baseURL: 'https://api.z.ai/api/anthropic', auth: { profiles: ['glm'] } },
        kept: { baseURL: 'https://kept.example.com', env: { TOKEN: 'sk-secret-value' } },
      },
    },
    [],
  );

  invariant(result.kind === 'migrated', 'expected a migrated config');

  expect(result.notes).toStrictEqual([
    'atc config migrate: gateways.noURL is left out: it has no baseURL',
    'atc config migrate: gateways.claude is left out: its id is the built-in agent claude',
    'atc config migrate: gateways. is left out: its id is empty',
    'atc config migrate: gateways.glm is left out: profile glm is selected, but authProfiles has no usable profile by that name',
  ]);

  const migrated: unknown = JSON.parse(result.text);
  const agents = getRecord(getRecord({ migrated }, 'migrated'), 'agents');

  expect(Object.keys(agents)).toStrictEqual(['claude', 'grok', 'codex', 'kept']);
});

test('it parses the migrated config into the entries the old keys gave', () => {
  const legacy = {
    claudeBin: '/opt/claude',
    claudeArgs: ['--verbose'],
    claudeAuth: { profiles: ['claude'] },
    grokBin: 'my-grok',
    codexArgs: ['--search'],
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      glm: { secret: 'glm', host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    },
    gateways: {
      inherits: { baseURL: 'https://one.example.com' },
      own: {
        baseURL: 'https://two.example.com',
        bin: '/opt/other',
        args: ['--x'],
        label: 'Two',
        mark: 'T',
        env: { DEBUG: '1' },
        settings: { model: 'opus' },
        apiKeyHelper: 'op read x',
      },
      glm: {
        baseURL: 'https://api.z.ai/api/anthropic',
        apiKeyHelper: 'op read glm',
        auth: {
          profiles: ['glm'],
          placeholderEnv: { ANTHROPIC_AUTH_TOKEN: 'broker-placeholder' },
          args: ['--plugin-dir', '/opt/auto-mode/mods/auto-mode'],
        },
      },
    },
  };

  const result = buildMigratedConfig(legacy, []);

  invariant(result.kind === 'migrated', 'expected a migrated config');

  const written: unknown = JSON.parse(result.text);
  const migrated = parseConfig(SHIPPED_HARNESS_PLUGINS, written);

  const converted = collectLegacyAgents(
    {
      claudeBin: legacy.claudeBin,
      claudeArgs: legacy.claudeArgs,
      claudeAuth: legacy.claudeAuth,
      grokBin: legacy.grokBin,
      grokArgs: [],
      codexBin: 'codex',
      codexArgs: legacy.codexArgs,
      gateways: legacy.gateways,
    },
    collectAuthProfiles(legacy.authProfiles).profiles,
  );

  expect({ agents: migrated.agents, errors: migrated.agentErrors }).toStrictEqual({
    agents: converted.agents,
    errors: [],
  });
});

test("it carries claudeAuth's MCP servers into the migrated claude entry", () => {
  const legacy = {
    claudeAuth: {
      profiles: ['claude', 'linear'],
      mcpServers: { linear: { url: 'https://mcp.linear.app/mcp', profile: 'linear' } },
    },
    authProfiles: {
      claude: {
        secret: 'claude-setup-token',
        host: 'api.anthropic.com',
        header: 'authorization',
        scheme: 'bearer',
      },
      linear: {
        secret: 'linear-remote-vm-agents',
        host: 'mcp.linear.app',
        header: 'authorization',
        scheme: 'bearer',
      },
    },
  };

  const result = buildMigratedConfig(legacy, []);

  invariant(result.kind === 'migrated', 'expected a migrated config');

  const written: unknown = JSON.parse(result.text);
  const claude = getRecord(getRecord({ written }, 'written'), 'agents')['claude'];

  expect(claude).toStrictEqual({
    auth: {
      profiles: ['claude', 'linear'],
      mcpServers: { linear: { url: 'https://mcp.linear.app/mcp', profile: 'linear' } },
    },
  });

  expect(parseConfig(SHIPPED_HARNESS_PLUGINS, written).agents).toStrictEqual([
    {
      id: 'claude',
      kind: 'claude',
      label: 'Claude',
      mark: 'c',
      bin: 'claude',
      args: [],
      env: {},
      auth: {
        profiles: ['claude', 'linear'],
        placeholderEnv: {},
      },
      mcpServers: [
        {
          name: 'linear',
          url: 'https://mcp.linear.app/mcp',
          profile: 'linear',
          header: 'authorization',
        },
      ],
    },
    { id: 'grok', kind: 'grok', label: 'Grok', mark: 'g', bin: 'grok', args: [], env: {} },
    { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
  ]);
});

test('it takes the default for an old key of the wrong type', () => {
  const result = buildMigratedConfig(
    {
      claudeBin: 7,
      claudeArgs: 'not-an-array',
      grokBin: 'my-grok',
      grokArgs: ['--yolo', 3, null],
    },
    [],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify({ agents: { claude: {}, grok: { bin: 'my-grok', args: ['--yolo'] }, codex: {} } }, null, 2)}\n`,
    notes: [],
  });
});

test('it reports a file that already uses agents as current', () => {
  expect(buildMigratedConfig({ agents: { claude: {} } }, [])).toStrictEqual({
    kind: 'current',
    registries: ['agents'],
  });
});

test('it rewrites a legacy placeholder in a file that already uses agents', () => {
  const result = buildMigratedConfig(
    {
      agents: { claude: {} },
      authProfiles: {
        glm: {
          secret: 'glm',
          host: 'api.z.ai',
          header: 'authorization',
          scheme: 'bearer',
          env: { GLM_TOKEN: 'old-broker-placeholder' },
        },
      },
    },
    ['old-broker-placeholder'],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify(
      {
        agents: { claude: {} },
        authProfiles: {
          glm: {
            secret: 'glm',
            host: 'api.z.ai',
            header: 'authorization',
            scheme: 'bearer',
            env: { GLM_TOKEN: 'broker-placeholder' },
          },
        },
      },
      null,
      2,
    )}\n`,
    notes: [],
  });
});

test('it refuses a mixed file with the keys it found', () => {
  expect(buildMigratedConfig({ agents: {}, codexBin: 'x', gateways: {} }, [])).toStrictEqual({
    kind: 'unusable',
    detail:
      "codexBin and gateways cannot be set together with agents; move them into agents or run 'atc config migrate'",
  });
});

test('it refuses a root that is not an object', () => {
  expect(buildMigratedConfig([], [])).toStrictEqual({
    kind: 'unusable',
    detail: 'the root is an array, not an object',
  });
});

test('it drops a removed key from a file that already uses agents and notes it', () => {
  const result = buildMigratedConfig(
    {
      agents: { claude: {} },
      resumeInterruptedTurns: true,
      leader: 'ctrl-a',
    },
    [],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify({ agents: { claude: {} }, leader: 'ctrl-a' }, null, 2)}\n`,
    notes: ['atc config migrate: resumeInterruptedTurns is dropped: atc no longer reads it'],
  });
});

test('it drops a removed key while it moves the old agent keys into agents', () => {
  const result = buildMigratedConfig(
    { claudeBin: '/opt/claude', resumeInterruptedTurns: false },
    [],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify({ agents: { claude: { bin: '/opt/claude' }, grok: {}, codex: {} } }, null, 2)}\n`,
    notes: ['atc config migrate: resumeInterruptedTurns is dropped: atc no longer reads it'],
  });
});

test('it moves the old source keys into sources and drops a workspaces section they leave empty', () => {
  const result = buildMigratedConfig(
    {
      agents: { claude: {} },
      dirs: { roots: ['~/code'] },
      workspaces: { githubOwner: 'acme-tools', sources: null },
    },
    [],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify(
      {
        agents: { claude: {} },
        sources: { dirs: { roots: ['~/code'] }, github: { owner: 'acme-tools' }, git: {} },
      },
      null,
      2,
    )}\n`,
    notes: [],
  });
});

test('it writes sources in the place of workspaces when that section holds the first old key, and keeps its other keys', () => {
  const result = buildMigratedConfig(
    {
      agents: { claude: {} },
      workspaces: { root: '~/ws', sources: ['git'] },
      leader: 'ctrl-a',
      dirs: { roots: [] },
    },
    [],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify(
      {
        agents: { claude: {} },
        sources: { git: {} },
        workspaces: { root: '~/ws' },
        leader: 'ctrl-a',
      },
      null,
      2,
    )}\n`,
    notes: [],
  });
});

test('it notes each old source value it leaves out', () => {
  const result = buildMigratedConfig(
    {
      agents: { claude: {} },
      workspaces: { githubOwner: 'acme/tools', sources: ['forge', 'github'] },
    },
    [],
  );

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify({ agents: { claude: {} }, sources: { github: {} } }, null, 2)}\n`,
    notes: [
      'atc config migrate: workspaces.githubOwner is not a GitHub account or organization; it is left out',
      "atc config migrate: workspaces.sources holds 'forge', which is not a source atc offers; it is left out",
    ],
  });
});

test.each([
  [
    'workspaces.githubOwner',
    { sources: { github: { owner: 'north-labs' } }, workspaces: { githubOwner: 'south-labs' } },
  ],
  ['dirs', { sources: {}, dirs: { roots: ['~/code'] } }],
])('it refuses a file that sets sources beside the old key %s', (key, file) => {
  expect(buildMigratedConfig({ agents: { claude: {} }, ...file }, [])).toStrictEqual({
    kind: 'unusable',
    detail: `${key} cannot be set together with sources; move it into sources and remove it`,
  });
});

test('it reports a file that already uses agents and sources as current', () => {
  expect(buildMigratedConfig({ agents: { claude: {} }, sources: { git: {} } }, [])).toStrictEqual({
    kind: 'current',
    registries: ['agents', 'sources'],
  });
});

test('it reports a file that uses sources and sets no old key as current, without adding agents', () => {
  expect(buildMigratedConfig({ sources: { git: {} } }, [])).toStrictEqual({
    kind: 'current',
    registries: ['sources'],
  });
});

test('it drops only the removed key from a file that uses sources and sets no old agent key', () => {
  const result = buildMigratedConfig({ sources: { git: {} }, resumeInterruptedTurns: true }, []);

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify({ sources: { git: {} } }, null, 2)}\n`,
    notes: ['atc config migrate: resumeInterruptedTurns is dropped: atc no longer reads it'],
  });
});

test('it moves the old agent keys of a file that uses sources into agents', () => {
  const result = buildMigratedConfig({ sources: { git: {} }, codexBin: '/opt/codex' }, []);

  expect(result).toStrictEqual({
    kind: 'migrated',
    text: `${JSON.stringify(
      { sources: { git: {} }, agents: { claude: {}, grok: {}, codex: { bin: '/opt/codex' } } },
      null,
      2,
    )}\n`,
    notes: [],
  });
});
