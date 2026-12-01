import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { grantTraversal } from '@atc/core/test-utils/grant-traversal';
import { resolveUnprivilegedUser } from '@atc/core/test-utils/resolve-unprivileged-user';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { READ_PROJECT_SETTINGS_SCRIPT } from './read-project-settings-script';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-settings-script-');
  const user = resolveUnprivilegedUser();

  mkdirSync(join(temporaryDirectory.path, '.claude'));
  registerTestCleanup(grantTraversal(temporaryDirectory.path, user, temporaryDirectory.path));

  return {
    directory: temporaryDirectory.path,
    runAsUnprivileged: async (argv: string[]) => {
      const subprocess = Bun.spawn(['sh', '-c', READ_PROJECT_SETTINGS_SCRIPT, 'sh', ...argv], {
        stdout: 'pipe',
        stderr: 'ignore',
        ...user,
      });

      return {
        stdout: await new Response(subprocess.stdout).text(),
        exitCode: await subprocess.exited,
      };
    },
  };
}

test('it reports a settings file that the user cannot read as unreadable, never as its content', async () => {
  const ctx = setupTest();
  const settings = join(ctx.directory, '.claude/settings.json');

  writeFileSync(settings, '{}');
  chmodSync(settings, 0o000);

  const result = await ctx.runAsUnprivileged([ctx.directory, '.claude/settings.json', '--']);

  expect(result).toStrictEqual({ stdout: `${settings}\0U\0`, exitCode: 0 });
});

test('it reports the content of a settings file that the user can read', async () => {
  const ctx = setupTest();
  const settings = join(ctx.directory, '.claude/settings.json');

  writeFileSync(settings, '{}');
  chmodSync(settings, 0o644);

  const result = await ctx.runAsUnprivileged([ctx.directory, '.claude/settings.json', '--']);

  expect(result).toStrictEqual({
    stdout: `${settings}\0F${Buffer.from('{}').toString('base64')}\0`,
    exitCode: 0,
  });
});
