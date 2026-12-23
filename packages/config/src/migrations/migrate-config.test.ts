import { expect, test } from 'bun:test';
import invariant from 'tiny-invariant';
import { migrateConfig } from './migrate-config';

test('it runs every migration in one pass, an old placeholder in a gateway included', () => {
  expect(
    migrateConfig(
      {
        resumeInterruptedTurns: true,
        gateways: {
          tern: {
            baseURL: 'https://tern.example.com',
            auth: { profiles: ['tern'], placeholderEnv: { TERN_KEY: 'old' } },
          },
        },
        dirs: { roots: ['~/code'] },
        keymap: 'standard',
        walrus: 1,
      },
      { legacyBrokerPlaceholders: ['old'] },
    ),
  ).toStrictEqual({
    kind: 'migrated',
    config: {
      agents: {
        claude: {},
        grok: {},
        codex: {},
        tern: {
          kind: 'claude',
          baseURL: 'https://tern.example.com',
          auth: { profiles: ['tern'], placeholderEnv: { TERN_KEY: 'broker-placeholder' } },
        },
      },
      sources: { dirs: { roots: ['~/code'] }, github: {}, git: {} },
      keymap: 'standard',
      walrus: 1,
    },
    renames: [
      { from: 'gateways', to: 'agents' },
      { from: 'dirs', to: 'sources.dirs' },
      { from: 'resumeInterruptedTurns', to: null },
      { from: 'old', to: 'broker-placeholder' },
    ],
    leftOut: [],
  });
});

test('it leaves its own result unchanged', () => {
  const context = { legacyBrokerPlaceholders: ['old'] };

  const first = migrateConfig(
    {
      claudeBin: '/opt/claude',
      workspaces: { githubOwner: 'acme-tools' },
      resumeInterruptedTurns: false,
      authProfiles: { vault: { env: { VAULT_TOKEN: 'old' } } },
    },
    context,
  );

  invariant(first.kind === 'migrated', 'expected the first pass to migrate the file');

  expect(migrateConfig(first.config, context)).toStrictEqual({
    kind: 'migrated',
    config: first.config,
    renames: [],
    leftOut: [],
  });
});

test('it refuses a file when any one migration finds both names', () => {
  expect(
    migrateConfig({ claudeBin: 'x', sources: {}, dirs: {} }, { legacyBrokerPlaceholders: [] }),
  ).toMatchObject({ kind: 'conflict', detail: expect.stringContaining('then delete dirs') });
});
