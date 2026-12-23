import { expect, test } from 'bun:test';
import { migrateBrokerPlaceholders } from './migrate-broker-placeholders';

test('it replaces an old placeholder in a profile and in an agent, and reports each one once', () => {
  expect(
    migrateBrokerPlaceholders(
      {
        authProfiles: { vault: { env: { VAULT_TOKEN: 'older', VAULT_URL: 'https://v' } } },
        agents: { tern: { auth: { placeholderEnv: { TERN_KEY: 'old', TERN_TOKEN: 'older' } } } },
      },
      { legacyBrokerPlaceholders: ['old', 'older'] },
    ),
  ).toStrictEqual({
    kind: 'migrated',
    config: {
      authProfiles: {
        vault: { env: { VAULT_TOKEN: 'broker-placeholder', VAULT_URL: 'https://v' } },
      },
      agents: {
        tern: {
          auth: {
            placeholderEnv: { TERN_KEY: 'broker-placeholder', TERN_TOKEN: 'broker-placeholder' },
          },
        },
      },
    },
    renames: [
      { from: 'older', to: 'broker-placeholder' },
      { from: 'old', to: 'broker-placeholder' },
    ],
    leftOut: [],
  });
});

test.each([
  [{ authProfiles: { vault: { secret: 'old' } } }],
  [{ authProfiles: { vault: { env: { VAULT_TOKEN: 'broker-placeholder' } } } }],
  [{ authProfiles: ['old'], agents: 'old' }],
])('it leaves %j unchanged', (config) => {
  expect(migrateBrokerPlaceholders(config, { legacyBrokerPlaceholders: ['old'] })).toStrictEqual({
    kind: 'migrated',
    config,
    renames: [],
    leftOut: [],
  });
});
