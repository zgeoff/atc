import { expect, test } from 'bun:test';
import invariant from 'tiny-invariant';
import { migrateAgentKeys } from './migrate-agent-keys';

test('it moves every old agent key into agents, at the place of the first one', () => {
  expect(
    migrateAgentKeys({
      leader: 'ctrl-a',
      claudeBin: '/opt/claude',
      claudeArgs: ['--verbose'],
      claudeAuth: { profiles: ['claude'] },
      hooks: {},
      grokBin: '/opt/grok',
      grokArgs: ['--yolo'],
      codexBin: '/opt/codex',
      codexArgs: ['--search'],
      mcpHTTP: { port: 7000 },
    }),
  ).toStrictEqual({
    kind: 'migrated',
    config: {
      leader: 'ctrl-a',
      agents: {
        claude: { bin: '/opt/claude', args: ['--verbose'], auth: { profiles: ['claude'] } },
        grok: { bin: '/opt/grok', args: ['--yolo'] },
        codex: { bin: '/opt/codex', args: ['--search'] },
      },
      hooks: {},
      mcpHTTP: { port: 7000 },
    },
    renames: [
      { from: 'claudeBin', to: 'agents.claude.bin' },
      { from: 'claudeArgs', to: 'agents.claude.args' },
      { from: 'claudeAuth', to: 'agents.claude.auth' },
      { from: 'grokBin', to: 'agents.grok.bin' },
      { from: 'grokArgs', to: 'agents.grok.args' },
      { from: 'codexBin', to: 'agents.codex.bin' },
      { from: 'codexArgs', to: 'agents.codex.args' },
    ],
    leftOut: [],
  });
});

test('it keeps the order of the other keys and puts agents where the first old key was', () => {
  const result = migrateAgentKeys({ leader: 'ctrl-a', grokBin: 'g', hooks: {}, codexBin: 'c' });

  invariant(result.kind === 'migrated', 'expected the file to migrate');

  expect(Object.keys(result.config)).toStrictEqual(['leader', 'agents', 'hooks']);
});

test('it gives a gateway the claude bin and args it inherited, and keeps its own fields as written', () => {
  expect(
    migrateAgentKeys({
      claudeBin: '/opt/claude',
      claudeArgs: ['--verbose'],
      gateways: {
        tern: { baseURL: 'https://tern.example.com', label: 'Tern' },
        plover: { baseURL: 'https://plover.example.com', bin: '/opt/plover', args: [] },
      },
    }),
  ).toStrictEqual({
    kind: 'migrated',
    config: {
      agents: {
        claude: { bin: '/opt/claude', args: ['--verbose'] },
        grok: {},
        codex: {},
        tern: {
          kind: 'claude',
          bin: '/opt/claude',
          args: ['--verbose'],
          baseURL: 'https://tern.example.com',
          label: 'Tern',
        },
        plover: {
          kind: 'claude',
          bin: '/opt/plover',
          args: [],
          baseURL: 'https://plover.example.com',
        },
      },
    },
    renames: [
      { from: 'claudeBin', to: 'agents.claude.bin' },
      { from: 'claudeArgs', to: 'agents.claude.args' },
      { from: 'gateways', to: 'agents' },
    ],
    leftOut: [],
  });
});

test('it leaves out a gateway that would start plain Claude or replace a built-in agent, and says why', () => {
  expect(
    migrateAgentKeys({
      gateways: {
        tern: { label: 'Tern' },
        plover: 'https://plover.example.com',
        codex: { baseURL: 'https://codex.example.com' },
      },
    }),
  ).toStrictEqual({
    kind: 'migrated',
    config: { agents: { claude: {}, grok: {}, codex: {} } },
    renames: [{ from: 'gateways', to: 'agents' }],
    leftOut: [
      'gateways.tern is left out: it has no baseURL',
      'gateways.plover is left out: it has no baseURL',
      'gateways.codex is left out: its id is the built-in agent codex',
    ],
  });
});

test('it leaves out a gateway field that gateways ignored, which agents would act on', () => {
  expect(
    migrateAgentKeys({
      gateways: { tern: { baseURL: 'https://tern.example.com', pluginDirs: ['/opt/tern'] } },
    }),
  ).toMatchObject({
    config: { agents: { tern: { kind: 'claude', baseURL: 'https://tern.example.com' } } },
    leftOut: ['gateways.tern.pluginDirs is left out: gateways never read it'],
  });
});

test('it leaves out a value of the wrong type and names its key without the value', () => {
  expect(
    migrateAgentKeys({
      claudeBin: 7,
      claudeArgs: 'sk-not-a-list',
      grokArgs: ['--yolo', 3],
      gateways: [],
    }),
  ).toStrictEqual({
    kind: 'migrated',
    config: { agents: { claude: {}, grok: { args: ['--yolo'] }, codex: {} } },
    renames: [
      { from: 'claudeBin', to: 'agents.claude.bin' },
      { from: 'claudeArgs', to: 'agents.claude.args' },
      { from: 'grokArgs', to: 'agents.grok.args' },
      { from: 'gateways', to: 'agents' },
    ],
    leftOut: [
      'claudeBin is left out: it is not a non-empty string',
      'claudeArgs is left out: it is not an array of strings',
      'each value in grokArgs that is not a string is left out',
      'gateways is left out: it is not an object',
    ],
  });
});

test('it leaves unset a value that is null or that agents already defaults to', () => {
  expect(
    migrateAgentKeys({ claudeBin: 'claude', claudeArgs: [], claudeAuth: null, gateways: null }),
  ).toMatchObject({ config: { agents: { claude: {}, grok: {}, codex: {} } }, leftOut: [] });
});

test.each([
  [
    { agents: {}, claudeBin: 'x' },
    'config.json sets agents and also claudeBin, an old name for settings that agents now holds; copy any value you still need into agents, then delete claudeBin',
  ],
  [
    { gateways: {}, agents: {}, codexArgs: [] },
    'config.json sets agents and also gateways and codexArgs, old names for settings that agents now holds; copy any value you still need into agents, then delete gateways and codexArgs',
  ],
])('it refuses %j and names each old key to delete', (config, detail) => {
  expect(migrateAgentKeys(config)).toStrictEqual({ kind: 'conflict', detail });
});

test.each([[{}], [{ leader: 'ctrl-a' }], [{ agents: { claude: { bin: '/opt/claude' } } }]])(
  'it leaves %j unchanged',
  (config) => {
    expect(migrateAgentKeys(config)).toStrictEqual({
      kind: 'migrated',
      config,
      renames: [],
      leftOut: [],
    });
  },
);
