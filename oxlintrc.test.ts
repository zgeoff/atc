import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

function setupTest() {
  const overrideSchema = z.object({
    files: z.array(z.string()),
    rules: z.record(z.string(), z.unknown()),
  });

  const configSchema = z.object({ overrides: z.array(overrideSchema) });
  const text = readFileSync(join(import.meta.dir, '.oxlintrc.json'), 'utf8');
  const config = configSchema.parse(Bun.JSONC.parse(text));

  const globs = config.overrides
    .filter((override) => Array.isArray(override.rules['zgeoff/no-restricted-words']))
    .flatMap((override) => override.files.map((pattern) => new Bun.Glob(pattern)));

  return {
    isBanned: (path: string) => globs.some((glob) => glob.match(path)),
    readEntries: (directory: string) =>
      readdirSync(join(import.meta.dir, directory), { withFileTypes: true }).map((entry) => ({
        path: `${directory}/${entry.name}`,
        isFolder: entry.isDirectory(),
      })),
  };
}

test('it bans the imp words in the app source, except in the files that ship the imp plugin and their tests', () => {
  const ctx = setupTest();

  const listedByFile = new Set(['packages/app/src/cli', 'packages/app/src/plugins']);

  const paths = [
    ...ctx
      .readEntries('packages/app/src')
      .filter((entry) => !listedByFile.has(entry.path))
      .map((entry) => (entry.isFolder ? `${entry.path}/probe.ts` : entry.path)),
    ...[...listedByFile].flatMap((folder) => ctx.readEntries(folder).map((entry) => entry.path)),
  ];

  expect(paths.filter((path) => !ctx.isBanned(path)).toSorted()).toStrictEqual([
    'packages/app/src/cli/run-session-action.test.ts',
    'packages/app/src/plugins/build-harness-plugins.test.ts',
    'packages/app/src/plugins/build-shipped-daemon-options.test.ts',
    'packages/app/src/plugins/create-plugin-contract.test.ts',
    'packages/app/src/plugins/create-provider-state-dir.test.ts',
    'packages/app/src/plugins/create-shipped-execution-provider.test.ts',
    'packages/app/src/plugins/load-execution-plugins.test.ts',
    'packages/app/src/plugins/load-shipped-config.test.ts',
    'packages/app/src/plugins/pick-provider-state-dir.test.ts',
    'packages/app/src/plugins/run-shipped-config-migrate.test.ts',
    'packages/app/src/plugins/shipped-execution-plugins.test.ts',
    'packages/app/src/plugins/shipped-execution-plugins.ts',
    'packages/app/src/plugins/shipped-harness-plugins.test.ts',
  ]);
});

test('it bans the imp words in every other package, except the imp execution plugin', () => {
  const ctx = setupTest();

  const groups = new Set(['packages/execution', 'packages/harnesses', 'packages/sources']);

  const packages = ctx
    .readEntries('packages')
    .filter((entry) => entry.isFolder && entry.path !== 'packages/app')
    .flatMap((entry) => (groups.has(entry.path) ? ctx.readEntries(entry.path) : [entry]))
    .filter((entry) => entry.isFolder);

  expect(
    packages.map((entry) => `${entry.path}/src/probe.ts`).filter((path) => !ctx.isBanned(path)),
  ).toStrictEqual(['packages/execution/imp/src/probe.ts']);
});
