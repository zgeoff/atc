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
  const releases = join(temporaryDirectory.path, 'releases.json');

  mkdirSync(assets);

  // `gh release view` answers from the file of the tag's assets, and says the release is missing
  // without one; `gh release list` answers from the releases file
  createStubBin(bin, 'gh', {
    script: [
      '#!/bin/sh',
      `if [ "$2" = list ]; then cat '${releases}'; exit 0; fi`,
      `if [ "$2" = view ]; then`,
      `  file='${assets}'/$(printf %s "$3" | tr / _)`,
      `  if [ -f "$file" ]; then cat "$file"; exit 0; fi`,
      `  echo 'release not found' >&2; exit 1`,
      'fi',
      `printf '%s\\n' "$@" >> '${calls}'`,
      '',
    ].join('\n'),
  });

  const tags = new Set<string>();

  const writeReleaseAssets = (version: string, names: readonly string[]): void => {
    tags.add(`@zgeoff/atc@${version}`);

    writeFileSync(
      join(assets, `@zgeoff_atc@${version}`),
      JSON.stringify({ assets: names.map((name) => ({ name })) }),
    );

    writeFileSync(releases, JSON.stringify([...tags].map((tagName) => ({ tagName }))));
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

  return { root, bin, calls, assets, releases, writeBinaries, writeReleaseAssets };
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
    '--clobber',
    '--repo',
    'example/tower',
    '',
  ]);
});

test('it uploads again when the release holds only some of the binaries', async () => {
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

  expect(readFileSync(ctx.calls, 'utf8').split('\n').slice(0, 2)).toStrictEqual([
    'release',
    'upload',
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

test('it refuses a download that lacks a binary the checksum file lists', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one', 'atc-linux-arm64': 'two' });

  rmSync(join(ctx.root, 'dist', 'atc-linux-arm64'));

  await expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: digest,
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrowWithMessage(Error, /lists atc-linux-arm64, which the download lacks/u);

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
  ).rejects.toThrowWithMessage(Error, /no binaries match dist\/atc-\*/u);
});

test('it refuses a checksum file that is not the one the build job output', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  ctx.writeBinaries({ 'atc-linux-x64': 'one' });

  await expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: Bun.SHA256.hash('another file', 'hex'),
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrowWithMessage(Error, /dist\/SHA256SUMS does not match the digest/u);

  expect(existsSync(ctx.calls)).toBeFalse();
});

test('it refuses a binary that differs from its line in the checksum file', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one' });

  writeFileSync(join(ctx.root, 'dist', 'atc-linux-x64'), 'swapped');

  await expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: digest,
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrowWithMessage(Error, /dist\/atc-linux-x64 does not match its line/u);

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

test('it fails and names an older release that lacks binaries, after it ships the checkout version', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.root, 'package.json'), JSON.stringify({ version: '4.2.0' }));

  const digest = ctx.writeBinaries({ 'atc-linux-x64': 'one' });

  ctx.writeReleaseAssets('4.1.0', ['atc-linux-x64']);
  ctx.writeReleaseAssets('4.0.0', ['atc-linux-x64', 'SHA256SUMS']);
  ctx.writeReleaseAssets('4.3.0', []);

  await expect(
    runReleaseUpload({
      root: ctx.root,
      repository: 'example/tower',
      checksumsDigest: digest,
      env: { ...process.env, PATH: `${ctx.bin}:${process.env['PATH'] ?? ''}` },
    }),
  ).rejects.toThrowWithMessage(Error, /^@zgeoff\/atc@4\.1\.0 lack binaries/u);

  expect(readFileSync(ctx.calls, 'utf8').split('\n')[2]).toBe('@zgeoff/atc@4.2.0');
});
