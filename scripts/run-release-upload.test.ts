import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { runReleaseUpload } from './run-release-upload';

function setupTest() {
  const temporaryDirectory = createTempDir('run-release-upload-');
  const root = join(temporaryDirectory.path, 'release');
  const bin = join(temporaryDirectory.path, 'bin');
  const calls = join(temporaryDirectory.path, 'gh-calls');

  mkdirSync(root, { recursive: true });

  const assets = join(temporaryDirectory.path, 'release-assets');

  mkdirSync(assets);

  // `gh release view` answers from the file of the tag's assets, and says the release is missing
  // without one
  createStubBin(bin, 'gh', {
    script: [
      '#!/bin/sh',
      `if [ "$2" = view ]; then`,
      `  file='${assets}'/$(printf %s "$3" | tr / _)`,
      `  if [ -f "$file" ]; then cat "$file"; exit 0; fi`,
      `  echo 'release not found' >&2; exit 1`,
      'fi',
      `printf '%s\\n' "$@" >> '${calls}'`,
      '',
    ].join('\n'),
  });

  const writeReleaseAssets = (version: string, names: readonly string[]): void => {
    writeFileSync(
      join(assets, `@zgeoff_atc@${version}`),
      JSON.stringify({ assets: names.map((name) => ({ name })) }),
    );
  };

  writeReleaseAssets('4.2.0', []);

  // Writes each binary and the checksum file that lists them, as the build job does, and returns
  // the digest of that file.
  const writeBinaries = (binaries: Readonly<Record<string, string>>): string => {
    mkdirSync(join(root, 'dist'), { recursive: true });

    const sums = Object.entries(binaries).map(([name, content]) => {
      writeFileSync(join(root, 'dist', name), content);

      return `${Bun.SHA256.hash(content, 'hex')}  ${name}\n`;
    });

    writeFileSync(join(root, 'dist', 'SHA256SUMS'), sums.join(''));

    return Bun.SHA256.hash(sums.join(''), 'hex');
  };

  return { root, bin, calls, assets, writeBinaries, writeReleaseAssets };
}

test('it uploads every binary and the checksums to the release of the checkout version', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one', 'atc-darwin-arm64': 'two' });

  await runReleaseUpload({
    root: ctx.root,
    repository: 'example/tower',
    checksumsDigest: digest,
    env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
  });

  expect(readFileSync(ctx.calls, 'utf8').split('\n')).toStrictEqual([
    'release',
    'upload',
    '@zgeoff/atc@4.2.0',
    'dist/atc-darwin-arm64',
    'dist/atc-linux-x64',
    'dist/SHA256SUMS',
    '--repo',
    'example/tower',
    '',
  ]);
});

test('it uploads only the binaries the release lacks, and replaces none it holds', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one', 'atc-darwin-arm64': 'two' });

  ctx.writeReleaseAssets('4.2.0', ['atc-linux-x64', 'SHA256SUMS']);

  await runReleaseUpload({
    root: ctx.root,
    repository: 'example/tower',
    checksumsDigest: digest,
    env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
  });

  expect(readFileSync(ctx.calls, 'utf8').split('\n')).toStrictEqual([
    'release',
    'upload',
    '@zgeoff/atc@4.2.0',
    'dist/atc-darwin-arm64',
    '--repo',
    'example/tower',
    '',
  ]);
});

test('it uploads nothing when the release holds every binary already', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one', 'atc-darwin-arm64': 'two' });

  ctx.writeReleaseAssets('4.2.0', ['atc-linux-x64', 'atc-darwin-arm64', 'SHA256SUMS']);

  await runReleaseUpload({
    root: ctx.root,
    repository: 'example/tower',
    checksumsDigest: digest,
    env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
  });

  expect(existsSync(ctx.calls)).toBeFalse();
});

test('it uploads nothing when the release of the checkout version does not exist yet', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one' });

  rmSync(join(ctx.assets, '@zgeoff_atc@4.2.0'));

  await runReleaseUpload({
    root: ctx.root,
    repository: 'example/tower',
    checksumsDigest: digest,
    env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
  });

  expect(existsSync(ctx.calls)).toBeFalse();
});

test('it refuses a download that lacks a binary the checksum file lists', () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one', 'atc-linux-arm64': 'two' });

  rmSync(join(ctx.root, 'dist', 'atc-linux-arm64'));

  expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: digest,
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrow(/lists atc-linux-arm64, which the download lacks/u);

  expect(existsSync(ctx.calls)).toBeFalse();
});

test('it refuses a checkout whose dist holds no binary', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.root, 'dist'), { recursive: true });
  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: Bun.SHA256.hash('', 'hex'),
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrow(/no binaries match dist\/atc-\*/u);
});

test('it refuses a checksum file that is not the one the build job output', () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  ctx.writeBinaries({ 'atc-linux-x64': 'one' });

  expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: Bun.SHA256.hash('another file', 'hex'),
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrow(/dist\/SHA256SUMS does not match the digest/u);

  expect(existsSync(ctx.calls)).toBeFalse();
});

test('it refuses a binary that differs from its line in the checksum file', () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one' });

  writeFileSync(join(ctx.root, 'dist', 'atc-linux-x64'), 'swapped');

  expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: digest,
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrow(/dist\/atc-linux-x64 does not match its line/u);

  expect(existsSync(ctx.calls)).toBeFalse();
});

test('it exits 1 and names the refusal when the checkout it runs in holds no binary', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.root, 'dist'), { recursive: true });
  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const upload = await run([process.execPath, join(import.meta.dir, 'run-release-upload.ts')], {
    cwd: ctx.root,
    env: {
      ...process.env,
      GITHUB_REPOSITORY: 'example/tower',
      PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}`,
    },
  });

  expect({ exitCode: upload.exitCode, stdout: upload.stdout, stderr: upload.stderr }).toStrictEqual(
    {
      exitCode: 1,
      stdout: '',
      stderr: `run-release-upload: no binaries match dist/atc-* under ${realpathSync(ctx.root)}\n`,
    },
  );
});
