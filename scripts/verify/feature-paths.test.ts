import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { collectFeatureScopes, isGlobMatch } from '@wringer/core';
import { loadWorkspacePackages } from '../load-workspace-packages.ts';
import { corePaths } from './core-paths.ts';
import { createVerifyRegistry } from './create-verify-registry.ts';
import { featurePaths, getUnplacedPackages, ignoredPaths, smokeFeatures } from './feature-paths.ts';

async function setupTest() {
  const rootDir = join(import.meta.dir, '..', '..');
  const registry = createVerifyRegistry();
  const scopes = collectFeatureScopes(registry);
  const smoke: readonly string[] = smokeFeatures;

  const trackedText = await Bun.$`git ls-files`.cwd(rootDir).text();

  return {
    rootDir,
    smoke,

    placingGlobs: [...corePaths, ...Object.values(featurePaths).flat(), ...ignoredPaths],
    trackedPaths: trackedText.trim().split('\n'),
    packageFolders: loadWorkspacePackages(rootDir).map((entry) => entry.directory),
    isIgnored: (path: string) => isGlobMatch(path, registry.ignore),
    collectFlagged: (path: string) =>
      isGlobMatch(path, registry.ignore)
        ? []
        : scopes.filter((scope) => isGlobMatch(path, scope.globs)).map((scope) => scope.name),
  };
}

test.each([
  { path: 'packages/daemon/src/index.ts', features: ['spawn-session', 'mcp-fleet-tools'] },
  { path: 'packages/lifecycle/src/index.ts', features: ['spawn-session', 'mcp-fleet-tools'] },
  { path: 'packages/app/src/cli.ts', features: ['spawn-session', 'mcp-fleet-tools'] },
  {
    path: 'packages/app/src/gateway.ts',
    features: ['spawn-session', 'mcp-fleet-tools', 'gateway-routing'],
  },
  { path: 'scripts/with-test-home.sh', features: ['spawn-session', 'mcp-fleet-tools'] },
  { path: 'scripts/verify/build-local-config.ts', features: ['spawn-session', 'mcp-fleet-tools'] },
  {
    path: 'scripts/verify/build-gateway-registry.ts',
    features: ['spawn-session', 'mcp-fleet-tools'],
  },
  {
    path: 'scripts/verify/build-service-token-file.ts',
    features: ['spawn-session', 'mcp-fleet-tools'],
  },
  { path: 'scripts/verify/build-home-command.ts', features: ['spawn-session', 'mcp-fleet-tools'] },
])('it flags only $features for a core change to $path', async (row) => {
  const ctx = await setupTest();

  expect(ctx.collectFlagged(row.path).toSorted()).toStrictEqual([...row.features].toSorted());
});

test.each([
  'scripts/verify/create-verify-registry.ts',
  'scripts/verify/feature-paths.ts',
  'scripts/verify/run-cli-command.ts',
])('it flags only the first smoke journey for a change to %s', async (path) => {
  const ctx = await setupTest();

  expect(ctx.smoke).toStrictEqual(['spawn-session', 'mcp-fleet-tools']);
  expect(ctx.collectFlagged(path)).toStrictEqual(['spawn-session']);
});

test.each([
  {
    path: 'packages/app/src/send/run-send.ts',
    features: ['spawn-session', 'mcp-fleet-tools', 'cli-send'],
  },
  {
    path: 'packages/app/src/message-get/run-message-get.ts',
    features: ['spawn-session', 'mcp-fleet-tools', 'cli-send'],
  },
  {
    path: 'packages/execution/docker/src/index.ts',
    features: ['spawn-session', 'mcp-fleet-tools', 'docker-target'],
  },
  {
    path: 'packages/execution/docker/src/test-utils/create-stand-in-image.ts',
    features: ['spawn-session', 'mcp-fleet-tools', 'docker-target'],
  },
  {
    path: 'packages/tui/src/index.ts',
    features: ['spawn-session', 'session-list-leader', 'kill-forget', 'mcp-fleet-tools'],
  },
  {
    path: 'packages/app/src/tui/create-tui-host.ts',
    features: ['spawn-session', 'session-list-leader', 'kill-forget', 'mcp-fleet-tools'],
  },
  {
    path: 'packages/app/src/events/run-events.ts',
    features: ['spawn-session', 'mcp-fleet-tools', 'events-stream'],
  },
])('it flags only $features for a change to $path', async (row) => {
  const ctx = await setupTest();

  expect(ctx.collectFlagged(row.path).toSorted()).toStrictEqual([...row.features].toSorted());
});

test.each([
  'package.json',
  'bun.lock',
  '.bun-version',
  'packages/app/package.json',
  'packages/harnesses/claude/package.json',
  'packages/execution/docker/package.json',
])('it flags no feature for a change to %s', async (path) => {
  const ctx = await setupTest();

  expect(ctx.collectFlagged(path)).toStrictEqual([]);
  expect(ctx.isIgnored(path)).toBeTrue();
});

test('it leaves the manifest of a new package unmapped', async () => {
  const ctx = await setupTest();

  expect({
    ignored: ctx.isIgnored('packages/new-thing/package.json'),
    flagged: ctx.collectFlagged('packages/new-thing/package.json'),
  }).toStrictEqual({ ignored: false, flagged: [] });
});

test('it flags the smoke features for a change to a package file that the verify CLI loads', async () => {
  const ctx = await setupTest();

  const built = await Bun.build({
    entrypoints: [join(ctx.rootDir, 'scripts', 'verify', 'verify.ts')],
    target: 'bun',
    metafile: true,
  });

  const loaded = Object.keys(built.metafile?.inputs ?? {}).filter((path) =>
    path.startsWith('packages/'),
  );

  expect(
    loaded.filter((path) => {
      const flagged = ctx.collectFlagged(path);

      return ctx.smoke.some((name) => !flagged.includes(name));
    }),
  ).toStrictEqual([]);
});

test('it places every workspace package in a list', async () => {
  const ctx = await setupTest();

  expect(ctx.packageFolders.length).toBeGreaterThan(0);

  expect(getUnplacedPackages(ctx.trackedPaths, ctx.packageFolders, ctx.placingGlobs)).toStrictEqual(
    [],
  );
});

test('it finds a new package that holds only a manifest and a test helper', async () => {
  const ctx = await setupTest();

  expect(
    getUnplacedPackages(
      [
        'packages/new-thing/package.json',
        'packages/new-thing/test-utils/make-thing.ts',
        'packages/core/src/run-thing.ts',
      ],
      ['packages/new-thing', 'packages/core'],
      ctx.placingGlobs,
    ),
  ).toStrictEqual(['packages/new-thing']);
});

test('it accepts a package that a glob names and refuses one that a wildcard names', () => {
  const files = ['packages/fir/package.json', 'packages/fir/src/run-thing.ts'];
  const nested = ['packages/group/fir/src/run-thing.ts'];

  expect({
    named: getUnplacedPackages(files, ['packages/fir'], ['packages/fir/**']),
    inBraceGroup: getUnplacedPackages(files, ['packages/fir'], ['packages/{fir,spruce}/**']),
    nested: getUnplacedPackages(nested, ['packages/group/fir'], ['packages/group/{fir,elm}/**']),
    longerName: getUnplacedPackages(
      files,
      ['packages/fir'],
      ['packages/firewood/**', 'packages/fir*/**'],
    ),
    wildcardInGroup: getUnplacedPackages(nested, ['packages/group/fir'], ['packages/group/*/**']),
    unnamed: getUnplacedPackages(files, ['packages/fir'], ['**/package.json']),
    manifestOnly: getUnplacedPackages(
      ['packages/fir/package.json'],
      ['packages/fir'],
      ['packages/{fir,spruce}/package.json'],
    ),
  }).toStrictEqual({
    named: [],
    inBraceGroup: [],
    nested: [],
    longerName: ['packages/fir'],
    wildcardInGroup: ['packages/group/fir'],
    unnamed: ['packages/fir'],
    manifestOnly: [],
  });
});

test('it maps every tracked file to a feature or the ignore list', async () => {
  const ctx = await setupTest();

  expect(
    ctx.trackedPaths.filter(
      (path) => !ctx.isIgnored(path) && ctx.collectFlagged(path).length === 0,
    ),
  ).toStrictEqual([]);
});
