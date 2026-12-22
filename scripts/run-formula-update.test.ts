import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { $ } from 'bun';
import { runFormulaUpdate } from './run-formula-update';

// Writes a release checkout whose dist/SHA256SUMS lists one binary, as the binaries job leaves it,
// and returns the digest of that file.
function setupTest(root: string) {
  const sums = 'abc123  atc-darwin-arm64\n';

  mkdirSync(join(root, 'dist'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });

  copyFileSync(
    join(import.meta.dir, 'build-formula.sh'),
    join(root, 'scripts', 'build-formula.sh'),
  );

  writeFileSync(join(root, 'dist', 'SHA256SUMS'), sums);

  return { sumsDigest: Bun.SHA256.hash(sums, 'hex') };
}

test('it commits the formula of the release version to the tap and pushes it', async () => {
  const git = await createGitFixture({ prefix: 'run-formula-update-' });

  const root = join(git.directory, 'release');
  const ctx = setupTest(root);

  await runFormulaUpdate({
    root,
    tapURL: git.upstream,
    version: '4.2.0',
    checksumsDigest: ctx.sumsDigest,
    workDir: git.directory,
    env: git.env,
  });

  const subject = await $`git log -1 --format=%s`.cwd(git.upstream).env(git.env).text();
  const formula = await $`git show HEAD:Formula/atc.rb`.cwd(git.upstream).env(git.env).text();

  expect(subject).toBe('atc 4.2.0\n');
  expect(formula).toInclude('releases/download/@zgeoff/atc@4.2.0');
});

test('it commits nothing to a tap whose formula is already at the release version', async () => {
  const git = await createGitFixture({ prefix: 'run-formula-update-' });

  const root = join(git.directory, 'release');
  const ctx = setupTest(root);

  await runFormulaUpdate({
    root,
    tapURL: git.upstream,
    version: '4.2.0',
    checksumsDigest: ctx.sumsDigest,
    workDir: join(git.directory, 'first'),
    env: git.env,
  });

  const before = await $`git rev-parse HEAD`.cwd(git.upstream).env(git.env).text();

  await runFormulaUpdate({
    root,
    tapURL: git.upstream,
    version: '4.2.0',
    checksumsDigest: ctx.sumsDigest,
    workDir: join(git.directory, 'second'),
    env: git.env,
  });

  const after = await $`git rev-parse HEAD`.cwd(git.upstream).env(git.env).text();

  expect(after).toBe(before);
});

test('it leaves a tap formula that is newer than the release version', async () => {
  const git = await createGitFixture({ prefix: 'run-formula-update-' });

  const root = join(git.directory, 'release');
  const ctx = setupTest(root);

  await runFormulaUpdate({
    root,
    tapURL: git.upstream,
    version: '4.3.0',
    checksumsDigest: ctx.sumsDigest,
    workDir: join(git.directory, 'newer'),
    env: git.env,
  });

  await runFormulaUpdate({
    root,
    tapURL: git.upstream,
    version: '4.2.0',
    checksumsDigest: ctx.sumsDigest,
    workDir: join(git.directory, 'older'),
    env: git.env,
  });

  const formula = await $`git show HEAD:Formula/atc.rb`.cwd(git.upstream).env(git.env).text();

  expect(formula).toInclude('version "4.3.0"');
});

test('it writes no formula from a SHA256SUMS that differs from the digest the build job output', async () => {
  const git = await createGitFixture({ prefix: 'run-formula-update-' });

  const root = join(git.directory, 'release');

  setupTest(root);

  await expect(
    runFormulaUpdate({
      root,
      tapURL: git.upstream,
      version: '4.2.0',
      checksumsDigest: Bun.SHA256.hash('def456  atc-darwin-arm64\n', 'hex'),
      workDir: git.directory,
      env: git.env,
    }),
  ).rejects.toThrow('dist/SHA256SUMS does not match the digest the build job output');
});

test('it exits 1 with the failing command status and stderr, and leaves the tap token out', async () => {
  const temporaryDirectory = createTempDir('run-formula-update-');
  const bin = join(temporaryDirectory.path, 'bin');
  const ctx = setupTest(temporaryDirectory.path);

  createStubBin(bin, 'git', {
    script: `#!/bin/sh\necho 'fatal: repository not found' >&2\nexit 128\n`,
  });

  const update = await run([process.execPath, join(import.meta.dir, 'run-formula-update.ts')], {
    cwd: temporaryDirectory.path,
    env: {
      ...process.env,
      GH_TOKEN: 'tap-token-for-a-test',
      TAP: 'example/homebrew-tower',
      VERSION: '4.2.0',
      BINARIES_SHA256SUMS: ctx.sumsDigest,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    },
  });

  expect({ exitCode: update.exitCode, stdout: update.stdout, stderr: update.stderr }).toStrictEqual(
    {
      exitCode: 1,
      stdout: '',
      stderr: 'run-formula-update: a command exited 128: fatal: repository not found\n',
    },
  );
});
