import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { runShippedConfigMigrate } from './run-shipped-config-migrate';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-shipped-config-');
  const directory = temporaryDirectory.path;

  return {
    directory,
    file: join(directory, 'config.json'),
    stateDir: join(directory, 'state'),
  };
}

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

  expect(code).toStrictEqual(0);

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
