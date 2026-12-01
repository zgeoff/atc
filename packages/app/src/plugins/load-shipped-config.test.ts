import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { loadShippedConfig } from './load-shipped-config';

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
