import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAuthBinding } from '@atc/daemon';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import {
  buildShippedDaemonOptions,
  loadShippedConfig,
  runShippedConfigMigrate,
} from './load-shipped-config';
import {
  SHIPPED_EXECUTION_PLUGINS,
  SHIPPED_LEGACY_BROKER_PLACEHOLDERS,
} from './shipped-execution-plugins';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-shipped-config-');
  const directory = temporaryDirectory.path;

  return {
    directory,
    file: join(directory, 'config.json'),
    stateDir: join(directory, 'state'),
  };
}

test('it loads a config that holds the old imp placeholder as the current placeholder, with a deprecation warning', () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.file,
    JSON.stringify({
      authProfiles: {
        vault: {
          secret: 'vault-token',
          host: 'vault.example.com',
          header: 'authorization',
          scheme: 'bearer',
          env: { VAULT_TOKEN: 'imp-broker-placeholder' },
        },
      },
    }),
  );

  const config = loadShippedConfig(ctx.file, { home: ctx.directory, state: ctx.stateDir });

  expect(config.authProfiles.get('vault')?.env).toStrictEqual({
    VAULT_TOKEN: 'broker-placeholder',
  });

  expect(config.deprecations).toStrictEqual([
    'config.json holds the placeholder imp-broker-placeholder, which atc reads as broker-placeholder; write broker-placeholder instead, since a later release stops reading the old value',
  ]);
});

test('it loads a config that holds the current placeholder with no warning', () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.file,
    JSON.stringify({
      authProfiles: {
        vault: {
          secret: 'vault-token',
          host: 'vault.example.com',
          header: 'authorization',
          scheme: 'bearer',
          env: { VAULT_TOKEN: 'broker-placeholder' },
        },
      },
    }),
  );

  const config = loadShippedConfig(ctx.file, { home: ctx.directory, state: ctx.stateDir });

  expect(config.authProfiles.get('vault')?.env).toStrictEqual({
    VAULT_TOKEN: 'broker-placeholder',
  });

  expect(config.deprecations).toStrictEqual([]);
});

test('it hashes a binding that holds the old imp placeholder as the binding that holds the current one, under the list the daemon options carry', () => {
  const legacyBrokerPlaceholders = buildShippedDaemonOptions({}).legacyBrokerPlaceholders;

  const gateway = {
    id: 'glm',
    baseURL: 'https://api.z.ai/api/anthropic',
    auth: { profiles: ['gh'], placeholderEnv: {} },
  };

  const legacy = buildAuthBinding(
    gateway,
    new Map([
      [
        'gh',
        buildMockAuthProfile({
          name: 'gh',
          secret: 'gh',
          kind: 'github',
          env: { GH_TOKEN: 'imp-broker-placeholder' },
        }),
      ],
    ]),
    legacyBrokerPlaceholders,
  );

  const current = buildAuthBinding(
    gateway,
    new Map([
      [
        'gh',
        buildMockAuthProfile({
          name: 'gh',
          secret: 'gh',
          kind: 'github',
          env: { GH_TOKEN: 'broker-placeholder' },
        }),
      ],
    ]),
    legacyBrokerPlaceholders,
  );

  invariant('binding' in legacy && 'binding' in current, 'expected both selections to resolve');

  expect(legacy.binding.hash).toBe(current.binding.hash);
});

test('it migrates a config that holds the old imp placeholder to the current placeholder', () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.file,
    JSON.stringify({
      authProfiles: {
        vault: {
          secret: 'vault-token',
          host: 'vault.example.com',
          header: 'authorization',
          scheme: 'bearer',
          env: { VAULT_TOKEN: 'imp-broker-placeholder' },
        },
      },
    }),
  );

  const code = runShippedConfigMigrate(ctx.file, true, {
    printText: () => {},
    print: () => {},
    printError: () => {},
  });

  expect(code).toBe(0);

  expect(JSON.parse(readFileSync(ctx.file, 'utf8'))).toStrictEqual({
    authProfiles: {
      vault: {
        secret: 'vault-token',
        host: 'vault.example.com',
        header: 'authorization',
        scheme: 'bearer',
        env: { VAULT_TOKEN: 'broker-placeholder' },
      },
    },
    agents: { claude: {}, grok: {}, codex: {} },
  });
});

test('it lists the legacy placeholders that the shipped execution plugins declare', async () => {
  const plugins = await Promise.all(
    [...SHIPPED_EXECUTION_PLUGINS.values()].map((loadPlugin) => loadPlugin()),
  );

  expect(plugins.flatMap((plugin) => plugin.legacyBrokerPlaceholders ?? [])).toStrictEqual([
    ...SHIPPED_LEGACY_BROKER_PLACEHOLDERS,
  ]);
});

test('it passes the legacy placeholders of the shipped execution plugins to the daemon', () => {
  expect(buildShippedDaemonOptions({ build: 'x' })).toStrictEqual({
    build: 'x',
    legacyBrokerPlaceholders: ['imp-broker-placeholder'],
  });
});
