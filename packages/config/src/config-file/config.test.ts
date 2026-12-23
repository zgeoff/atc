import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '@atc/core';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildStubHarnessPlugins } from '../test-utils/build-stub-harness-plugins';
import { loadConfig, parseConfig, renderDefaultConfig } from './config';
import type { Keymap } from './config';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-config-');

  return { directory: temporaryDirectory.path };
}

test('#parseConfig leaves every target unusable, local included, and grants no principal a target when the root is not an object', () => {
  expect(
    parseConfig(buildStubHarnessPlugins(), null, '/home/u/.config/atc/config.json'),
  ).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [],
    defaultTarget: null,
    targetErrors: [
      {
        scope: 'config',
        problem: 'config_malformed',
        path: '/home/u/.config/atc/config.json',
        detail: 'the root is null, not an object',
      },
    ],
    principals: new Map(),
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test.each([
  [[], 'the root is an array, not an object'],
  ['garbage', 'the root is a string, not an object'],
  [42, 'the root is a number, not an object'],
  [true, 'the root is a boolean, not an object'],
])('#parseConfig reports a malformed config when the root is %p', (raw, detail) => {
  expect(parseConfig(buildStubHarnessPlugins(), raw, '/c.json').targetErrors).toStrictEqual([
    { scope: 'config', problem: 'config_malformed', path: '/c.json', detail },
  ]);
});

test('#parseConfig falls back field by field when a field is wrong-typed instead of failing the whole file', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    leader: 3,
    restoreFleetOnRestart: 'no',
    dirs: 7,
  });

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
      { id: 'grok', kind: 'grok', label: 'Grok', mark: 'g', bin: 'grok', args: [], env: {} },
      { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: {
      renames: [{ from: 'dirs', to: 'sources.dirs' }],
      leftOut: [],
      write: null,
    },
  });
});

test('#parseConfig decodes a configured leader key', () => {
  expect(parseConfig(buildStubHarnessPlugins(), { leader: 'ctrl-a' }).leader).toStrictEqual({
    code: 1,
    label: '^A',
  });
});

test('#parseConfig falls back to the default leader key for an unknown one', () => {
  expect(parseConfig(buildStubHarnessPlugins(), { leader: 'ctrl-nope' }).leader).toStrictEqual({
    code: 0,
    label: '^Space',
  });
});

test.each<[unknown, Keymap, string[]]>([
  [undefined, 'vim', []],
  ['vim', 'vim', []],
  ['standard', 'standard', []],
  ['emacs', 'vim', ['keymap must be "vim" or "standard"; the TUI uses "vim"']],
  [3, 'vim', ['keymap must be "vim" or "standard"; the TUI uses "vim"']],
])('#parseConfig reads the keymap %j as %s', (keymap, expected, errors) => {
  const raw = keymap === undefined ? {} : { keymap };
  const config = parseConfig(buildStubHarnessPlugins(), raw);

  expect({ keymap: config.keymap, keymapErrors: config.keymapErrors }).toStrictEqual({
    keymap: expected,
    keymapErrors: errors,
  });
});

test('#parseConfig reads the old agent keys as the agents they became and reports each rename', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    claudeBin: '/opt/claude',
    claudeArgs: ['--verbose'],
    gateways: { tern: { baseURL: 'https://tern.example.com' } },
  });

  expect({
    agents: config.agents.map((agent) => [agent.id, agent.bin, agent.args, agent.baseURL]),
    agentErrors: config.agentErrors,
    targetErrors: config.targetErrors,
    migration: config.migration,
  }).toStrictEqual({
    agents: [
      ['claude', '/opt/claude', ['--verbose'], undefined],
      ['grok', 'grok', [], undefined],
      ['codex', 'codex', [], undefined],
      ['tern', '/opt/claude', ['--verbose'], 'https://tern.example.com'],
    ],
    agentErrors: [],
    targetErrors: [],
    migration: {
      renames: [
        { from: 'claudeBin', to: 'agents.claude.bin' },
        { from: 'claudeArgs', to: 'agents.claude.args' },
        { from: 'gateways', to: 'agents' },
      ],
      leftOut: [],
      write: null,
    },
  });
});

test('#parseConfig names the field of a migrated gateway that agents refuses', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    gateways: { tern: { baseURL: 'https://tern.example.com', label: 7 } },
  });

  expect(config.agentErrors).toStrictEqual(['agents.tern: label must be a non-empty string']);
});

test('#parseConfig collects the configured hooks map', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    hooks: { SessionAttached: [{ command: 'ork focus', directory: '/w', timeout: 2000 }] },
  });

  expect(config.hooks).toStrictEqual({
    SessionAttached: [{ command: 'ork focus', directory: '/w', timeout: 2000 }],
  });
});

test('#parseConfig loads exactly the sources a sources map holds, in its order, expanding a leading tilde to the home', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    { sources: { dirs: { roots: ['~/code'] }, git: {} } },
    '/c.json',
    { home: '/home/someone' },
  );

  expect({
    sources: config.sources,
    sourceErrors: config.sourceErrors,
    migration: config.migration,
  }).toStrictEqual({
    sources: [
      { id: 'dirs', kind: 'dirs', roots: ['/home/someone/code'] },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    migration: null,
  });
});

test('#parseConfig expands a leading tilde in a dirs root that holds a glob pattern', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    { sources: { dirs: { roots: ['~/projects/*/.worktrees/*', '~/wt/*/*/'] } } },
    '/c.json',
    { home: '/home/someone' },
  );

  expect(config.sources).toStrictEqual([
    {
      id: 'dirs',
      kind: 'dirs',
      roots: ['/home/someone/projects/*/.worktrees/*', '/home/someone/wt/*/*'],
    },
  ]);
});

test('#parseConfig offers no source for an empty sources map', () => {
  const config = parseConfig(buildStubHarnessPlugins(), { sources: {} });

  expect({ sources: config.sources, sourceErrors: config.sourceErrors }).toStrictEqual({
    sources: [],
    sourceErrors: [],
  });
});

test('#parseConfig reads the old source keys as the sources they became, with what it left out', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    {
      dirs: { roots: ['~/projects/', '/srv/work', 7, ''] },
      workspaces: { sources: ['git', 'dirs'] },
    },
    '/c.json',
    { home: '/home/someone' },
  );

  expect({
    sources: config.sources,
    sourceErrors: config.sourceErrors,
    migration: config.migration,
  }).toStrictEqual({
    sources: [
      { id: 'git', kind: 'git' },
      { id: 'dirs', kind: 'dirs', roots: ['/home/someone/projects', '/srv/work'] },
    ],
    sourceErrors: [],
    migration: {
      renames: [
        { from: 'dirs', to: 'sources.dirs' },
        { from: 'workspaces.sources', to: 'sources' },
      ],
      leftOut: ['each value in dirs.roots that is not a non-empty string is left out'],
      write: null,
    },
  });
});

test.each([
  ['dirs', { sources: {}, dirs: { roots: [] } }],
  [
    'workspaces.githubOwner',
    { workspaces: { githubOwner: 'south-labs' }, sources: { github: { owner: 'north-labs' } } },
  ],
  ['workspaces.sources', { sources: { git: {} }, workspaces: { sources: null } }],
])(
  '#parseConfig leaves every target unusable for a file that sets sources, naming the old key %s',
  (key, raw) => {
    const config = parseConfig(buildStubHarnessPlugins(), raw, '/c.json');

    expect({ targets: config.targets, targetErrors: config.targetErrors }).toStrictEqual({
      targets: [],
      targetErrors: [
        {
          scope: 'config',
          problem: 'config_malformed',
          path: '/c.json',
          detail: `config.json sets sources and also ${key}, an old name for settings that sources now holds; copy any value you still need into sources, then delete ${key}`,
        },
      ],
    });
  },
);

test('#parseConfig expands a leading tilde in a hook dir to the home', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    { hooks: { SessionAttached: [{ command: 'ork focus', directory: '~/w' }] } },
    '/c.json',
    { home: '/home/someone' },
  );

  expect(config.hooks).toStrictEqual({
    SessionAttached: [{ command: 'ork focus', directory: '/home/someone/w' }],
  });
});

test('#parseConfig reads the targets and default target a config sets', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    targets: { local: { provider: 'local-pty' }, box: { provider: 'remote-vm', image: 'dev' } },
    defaultTarget: 'box',
  });

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
      { id: 'grok', kind: 'grok', label: 'Grok', mark: 'g', bin: 'grok', args: [], env: {} },
      { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [
      { id: 'local', provider: 'local-pty', options: {} },
      { id: 'box', provider: 'remote-vm', options: { image: 'dev' } },
    ],
    defaultTarget: 'box',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig reads the principals a config sets', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    principals: { 'client-a': { targets: ['local'] } },
  });

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
      { id: 'grok', kind: 'grok', label: 'Grok', mark: 'g', bin: 'grok', args: [], env: {} },
      { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: new Map([['client-a', ['local']]]),
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig reads the daemons a config sets, expanding a token file under the home it is given', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    {
      daemons: {
        box: {
          address: '10.0.0.4:7420',
          principal: 'laptop',
          tokenFile: '~/.config/atc/box.token',
        },
        lab: { address: '10.0.0.5:7420', principal: 'laptop', token: 'not-a-real-token' },
      },
    },
    '/home/a/.config/atc/config.json',
    { home: '/home/a' },
  );

  expect(config).toMatchObject({
    daemons: new Map([
      [
        'box',
        {
          name: 'box',
          host: '10.0.0.4',
          port: 7420,
          token: { kind: 'file', path: '/home/a/.config/atc/box.token' },
          principal: 'laptop',
        },
      ],
    ]),
    daemonErrors: [
      'daemons.lab: a token never goes in the config; set tokenFile or tokenCommand instead',
    ],
  });
});

test('#parseConfig holds no targets and an error instead of throwing for a malformed targets map', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    agents: { claude: { bin: 'my-claude' } },
    targets: ['local'],
  });

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'my-claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [],
    defaultTarget: null,
    targetErrors: [
      { scope: 'targets', problem: 'targets must be a non-empty object of named targets' },
    ],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig reads the config a first run writes back as the defaults, without target errors', () => {
  const written: unknown = JSON.parse(renderDefaultConfig());

  expect(parseConfig(buildStubHarnessPlugins(), written)).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig gives a file with no agent keys at all the three built-in agents and no old keys', () => {
  const config = parseConfig(buildStubHarnessPlugins(), { leader: 'ctrl-a' });

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
      { id: 'grok', kind: 'grok', label: 'Grok', mark: 'g', bin: 'grok', args: [], env: {} },
      { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 1, label: '^A' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig loads exactly the agents an agents map holds and records no old keys', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    agents: { codex: {}, 'claude-b': { kind: 'claude' } },
  });

  expect(config).toStrictEqual({
    agents: [
      { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
      {
        id: 'claude-b',
        kind: 'claude',
        label: 'claude-b',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'codex',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig defaults to claude when the registry holds that id, wherever it sits', () => {
  const config = parseConfig(buildStubHarnessPlugins(), { agents: { codex: {}, claude: {} } });

  expect(config.defaultAgent).toBe('claude');
});

test('#parseConfig keeps reporting claude as the default agent for an empty registry', () => {
  const config = parseConfig(buildStubHarnessPlugins(), { agents: {} });

  expect(config).toStrictEqual({
    agents: [],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig leaves the registry empty with one error when agents is not an object', () => {
  const config = parseConfig(buildStubHarnessPlugins(), { agents: [] });

  expect(config).toStrictEqual({
    agents: [],
    agentErrors: ['agents must be an object of agent entries'],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig refuses a config that sets agents beside an old agent key', () => {
  const config = parseConfig(buildStubHarnessPlugins(), { agents: {}, claudeArgs: [] }, '/c.json');

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [],
    defaultTarget: null,
    targetErrors: [
      {
        scope: 'config',
        problem: 'config_malformed',
        path: '/c.json',
        detail:
          'config.json sets agents and also claudeArgs, an old name for settings that agents now holds; copy any value you still need into agents, then delete claudeArgs',
      },
    ],
    principals: new Map(),
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig restores the fleet on restart by default', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {});

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
      { id: 'grok', kind: 'grok', label: 'Grok', mark: 'g', bin: 'grok', args: [], env: {} },
      { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#parseConfig reads restoreFleetOnRestart set to false', () => {
  expect(
    parseConfig(buildStubHarnessPlugins(), { restoreFleetOnRestart: false }).restoreFleetOnRestart,
  ).toBe(false);
});

test('#parseConfig loads a config that holds the old placeholder and reports it once', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    {
      authProfiles: {
        vault: {
          secret: 'vault-token',
          host: 'vault.example.com',
          header: 'authorization',
          scheme: 'bearer',
          env: { VAULT_TOKEN: 'old-broker-placeholder', VAULT_SECRET: 'old-broker-placeholder' },
        },
      },
    },
    undefined,
    { legacyBrokerPlaceholders: ['old-broker-placeholder'] },
  );

  expect(config.authProfileErrors).toStrictEqual([]);

  expect(config.authProfiles.get('vault')?.env).toStrictEqual({
    VAULT_TOKEN: 'broker-placeholder',
    VAULT_SECRET: 'broker-placeholder',
  });

  expect(config.migration?.renames).toStrictEqual([
    { from: 'old-broker-placeholder', to: 'broker-placeholder' },
  ]);
});

test('#parseConfig reads each placeholder of the legacy list as the current placeholder', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    {
      authProfiles: {
        vault: {
          secret: 'vault-token',
          host: 'vault.example.com',
          header: 'authorization',
          scheme: 'bearer',
          env: { VAULT_TOKEN: 'older-broker-placeholder' },
        },
      },
    },
    undefined,
    { legacyBrokerPlaceholders: ['old-broker-placeholder', 'older-broker-placeholder'] },
  );

  expect(config.authProfiles.get('vault')?.env).toStrictEqual({
    VAULT_TOKEN: 'broker-placeholder',
  });

  expect(config.migration?.renames).toStrictEqual([
    { from: 'older-broker-placeholder', to: 'broker-placeholder' },
  ]);
});

test('#parseConfig keeps a secret name equal to the old placeholder as written', () => {
  const config = parseConfig(
    buildStubHarnessPlugins(),
    {
      authProfiles: { github: { secret: 'old-broker-placeholder', kind: 'github' } },
    },
    undefined,
    { legacyBrokerPlaceholders: ['old-broker-placeholder'] },
  );

  expect(config.authProfiles.get('github')).toStrictEqual({
    name: 'github',
    secret: 'old-broker-placeholder',
    kind: 'github',
    env: {},
    dependencies: [],
  });

  expect(config.migration).toBeNull();
});

test('#parseConfig reports no migration for a config that holds the current placeholder', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    authProfiles: {
      vault: {
        secret: 'vault-token',
        host: 'vault.example.com',
        header: 'authorization',
        scheme: 'bearer',
        env: { VAULT_TOKEN: 'broker-placeholder' },
      },
    },
  });

  expect(config.authProfiles.get('vault')?.env).toStrictEqual({
    VAULT_TOKEN: 'broker-placeholder',
  });

  expect(config.migration).toBeNull();
});

test('#parseConfig loads a config that still sets resumeInterruptedTurns and reports the key without its value', () => {
  const config = parseConfig(buildStubHarnessPlugins(), {
    resumeInterruptedTurns: true,
    leader: 'ctrl-a',
  });

  expect(config).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
      { id: 'grok', kind: 'grok', label: 'Grok', mark: 'g', bin: 'grok', args: [], env: {} },
      { id: 'codex', kind: 'codex', label: 'Codex', mark: 'c', bin: 'codex', args: [], env: {} },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 1, label: '^A' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: {
      renames: [{ from: 'resumeInterruptedTurns', to: null }],
      leftOut: [],
      write: null,
    },
  });
});

test('#renderDefaultConfig writes an agents map with the claude entry, a sources map with the three built-in sources, and no old agent or source key', () => {
  expect(JSON.parse(renderDefaultConfig())).toStrictEqual({
    agents: { claude: {} },
    sources: { dirs: { roots: [] }, github: {}, git: {} },
    hooks: {},
    leader: { code: 0, label: '^Space' },
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    list: { grouping: 'flat' },
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targets: {},
      cleanup: { enabled: true, check: 'unpushed' },
    },
  });
});

test('#loadConfig writes the default config when the file is missing', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'config.json');

  loadConfig(buildStubHarnessPlugins(), file, {
    legacyBrokerPlaceholders: [],
    home: join(ctx.directory, 'home'),
    state: join(ctx.directory, 'state'),
  });

  expect(JSON.parse(readFileSync(file, 'utf8'))).toStrictEqual({
    agents: { claude: {} },
    sources: { dirs: { roots: [] }, github: {}, git: {} },
    hooks: {},
    leader: { code: 0, label: '^Space' },
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    list: { grouping: 'flat' },
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targets: {},
      cleanup: { enabled: true, check: 'unpushed' },
    },
  });
});

test('#loadConfig leaves only the config file in its directory after it writes the default config', () => {
  const ctx = setupTest();

  loadConfig(buildStubHarnessPlugins(), join(ctx.directory, 'atc', 'config.json'), {
    legacyBrokerPlaceholders: [],
    home: join(ctx.directory, 'home'),
    state: join(ctx.directory, 'state'),
  });

  expect(readdirSync(join(ctx.directory, 'atc'))).toStrictEqual(['config.json']);
});

test('#loadConfig returns the defaults when the file is missing', () => {
  const ctx = setupTest();

  expect(
    loadConfig(buildStubHarnessPlugins(), join(ctx.directory, 'config.json'), {
      legacyBrokerPlaceholders: [],
      home: join(ctx.directory, 'home'),
      state: join(ctx.directory, 'state'),
    }),
  ).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#loadConfig reads an existing file against the home it is given', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'config.json');

  writeFileSync(
    file,
    JSON.stringify({
      agents: { claude: { bin: '/opt/claude' } },
      sources: { dirs: { roots: ['~/projects'] } },
    }),
  );

  expect(
    loadConfig(buildStubHarnessPlugins(), file, {
      legacyBrokerPlaceholders: [],
      home: join(ctx.directory, 'home'),
      state: join(ctx.directory, 'state'),
    }),
  ).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: '/opt/claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [{ id: 'dirs', kind: 'dirs', roots: [join(ctx.directory, 'home', 'projects')] }],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [{ id: 'local', provider: 'local-pty', options: {} }],
    defaultTarget: 'local',
    targetErrors: [],
    principals: null,
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#loadConfig creates the state directory it is given', () => {
  const ctx = setupTest();
  const state = join(ctx.directory, 'state', 'atc');

  loadConfig(buildStubHarnessPlugins(), join(ctx.directory, 'config.json'), {
    legacyBrokerPlaceholders: [],
    home: join(ctx.directory, 'home'),
    state,
  });

  expect(readdirSync(state)).toBeEmpty();
});

test('#loadConfig never overwrites an existing file it cannot use', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'config.json');

  writeFileSync(file, '{ "agents": ');

  loadConfig(buildStubHarnessPlugins(), file, {
    legacyBrokerPlaceholders: [],
    home: join(ctx.directory, 'home'),
    state: join(ctx.directory, 'state'),
  });

  expect(readFileSync(file, 'utf8')).toBe('{ "agents": ');
});

test('#loadConfig leaves every target unusable when the file cannot be read', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'config.json');

  mkdirSync(file);

  expect(
    loadConfig(buildStubHarnessPlugins(), file, {
      legacyBrokerPlaceholders: [],
      home: join(ctx.directory, 'home'),
      state: join(ctx.directory, 'state'),
    }),
  ).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [],
    defaultTarget: null,
    targetErrors: [{ scope: 'config', problem: 'config_unreadable', path: file, detail: 'EISDIR' }],
    principals: new Map(),
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test('#loadConfig leaves every target unusable when the file is not valid JSON', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'config.json');

  writeFileSync(file, '{ "agents": ');

  expect(
    loadConfig(buildStubHarnessPlugins(), file, {
      legacyBrokerPlaceholders: [],
      home: join(ctx.directory, 'home'),
      state: join(ctx.directory, 'state'),
    }),
  ).toStrictEqual({
    agents: [
      {
        id: 'claude',
        kind: 'claude',
        label: 'Claude',
        mark: 'c',
        bin: 'claude',
        args: [],
        env: {},
      },
    ],
    agentErrors: [],
    defaultAgent: 'claude',
    sources: [
      { id: 'dirs', kind: 'dirs', roots: [] },
      { id: 'github', kind: 'github', owner: null, bin: 'gh' },
      { id: 'git', kind: 'git' },
    ],
    sourceErrors: [],
    workspaces: {
      gitTransports: ['https', 'ssh'],
      root: null,
      targetRoots: new Map(),
      cleanup: { enabled: true, check: 'unpushed' },
      gitCredentials: new Map(),
    },
    authProfiles: new Map(),
    authProfileErrors: [],
    hooks: {},
    leader: { code: 0, label: '^Space' },
    targets: [],
    defaultTarget: null,
    targetErrors: [
      {
        scope: 'config',
        problem: 'config_malformed',
        path: file,
        detail: 'the file is not valid JSON',
      },
    ],
    principals: new Map(),
    principalErrors: [],
    workspaceErrors: [],
    daemons: new Map(),
    daemonErrors: [],
    restoreFleetOnRestart: true,
    animations: true,
    keymap: 'vim',
    keymapErrors: [],
    list: { grouping: 'flat' },
    migration: null,
  });
});

test.each<{ name: string; file: Record<string, unknown>; expected: boolean }>([
  { name: 'true when the file leaves it out', file: {}, expected: true },
  { name: 'false when the file sets false', file: { animations: false }, expected: false },
  { name: 'true when the file sets true', file: { animations: true }, expected: true },
  { name: 'true when the file sets a wrong type', file: { animations: 'off' }, expected: true },
])('#parseConfig reads animations as $name', (row) => {
  expect(parseConfig(buildStubHarnessPlugins(), row.file).animations).toBe(row.expected);
});

test.each<{
  name: string;
  file: Record<string, unknown>;
  expected: 'flat' | 'repo' | 'place';
}>([
  { name: 'flat when the file leaves it out', file: {}, expected: 'flat' },
  { name: 'repo when the file sets repo', file: { list: { grouping: 'repo' } }, expected: 'repo' },
  {
    name: 'place when the file sets place',
    file: { list: { grouping: 'place' } },
    expected: 'place',
  },
  {
    name: 'flat when the file sets an unknown value',
    file: { list: { grouping: 'x' } },
    expected: 'flat',
  },
  { name: 'flat when the file sets a wrong type', file: { list: 'place' }, expected: 'flat' },
])('#parseConfig reads the list grouping as $name', (row) => {
  expect(parseConfig(buildStubHarnessPlugins(), row.file).list.grouping).toBe(row.expected);
});

test('#loadConfig migrates a file in memory and leaves it as it was unless asked to write it', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'config.json');

  writeFileSync(file, '{"claudeBin":"/opt/claude"}');

  const config = loadConfig(buildStubHarnessPlugins(), file, {
    legacyBrokerPlaceholders: [],
    state: join(ctx.directory, 'state'),
  });

  expect({
    bin: config.agents[0]?.bin,
    write: config.migration?.write,
    text: readFileSync(file, 'utf8'),
  }).toStrictEqual({ bin: '/opt/claude', write: null, text: '{"claudeBin":"/opt/claude"}' });
});

test('#loadConfig writes the migrated file with every key it did not move, one it does not know included', () => {
  const ctx = setupTest();
  const file = join(ctx.directory, 'config.json');

  writeFileSync(
    file,
    JSON.stringify({
      mcpHTTP: { port: 7000 },
      dirs: { roots: ['~/code'] },
      keymap: 'standard',
      walrus: 1,
    }),
  );

  const config = loadConfig(buildStubHarnessPlugins(), file, {
    legacyBrokerPlaceholders: [],
    state: join(ctx.directory, 'state'),
    writeMigration: true,
  });

  const written: unknown = JSON.parse(readFileSync(file, 'utf8'));

  invariant(isRecord(written), 'the config is not an object');

  expect({
    kind: config.migration?.write?.kind,
    entries: Object.entries(written),
  }).toStrictEqual({
    kind: 'written',
    entries: [
      ['mcpHTTP', { port: 7000 }],
      ['sources', { dirs: { roots: ['~/code'] }, github: {}, git: {} }],
      ['keymap', 'standard'],
      ['walrus', 1],
    ],
  });
});

test.each([
  ['a current file', '{"agents":{"claude":{}}}'],
  ['a file with an old and a new name', '{"agents":{},"claudeBin":"x"}'],
  ['a file with no setting at all', '{}'],
])('#loadConfig writes nothing for %s', (_label, text) => {
  const ctx = setupTest();
  const directory = join(ctx.directory, 'atc');
  const file = join(directory, 'config.json');

  mkdirSync(directory);
  writeFileSync(file, text);

  loadConfig(buildStubHarnessPlugins(), file, {
    legacyBrokerPlaceholders: [],
    state: join(ctx.directory, 'state'),
    writeMigration: true,
  });

  expect({ text: readFileSync(file, 'utf8'), files: readdirSync(directory) }).toStrictEqual({
    text,
    files: ['config.json'],
  });
});
