import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';

// bun is a stand-in that writes a file for each --outfile it is given, and shasum is one that
// hands over to sha256sum, since a Linux host may hold only that one.
function setupTest() {
  const temporaryDirectory = createTempDir('build-binaries-');
  const directory = temporaryDirectory.path;
  const bin = join(directory, 'bin');

  mkdirSync(join(directory, 'scripts'));

  symlinkSync(
    join(import.meta.dir, 'build-binaries.sh'),
    join(directory, 'scripts', 'build-binaries.sh'),
  );

  createStubBin(bin, 'bun', {
    script: [
      '#!/bin/sh',
      'while [ $# -gt 0 ]; do',
      '  if [ "$1" = --outfile ]; then printf "compiled %s" "$2" > "$2"; fi',
      '  shift',
      'done',
      '',
    ].join('\n'),
  });

  createStubBin(bin, 'shasum', {
    script: ['#!/bin/sh', 'shift 2', 'exec sha256sum "$@"', ''].join('\n'),
  });

  return {
    directory,
    output: join(directory, 'github-output'),
    env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` },
  };
}

test('it outputs the SHA-256 of the checksum file that lists each binary it built', async () => {
  const ctx = setupTest();

  await Bun.write(ctx.output, '');

  const built = await run(['bash', join(ctx.directory, 'scripts/build-binaries.sh'), 'linux-x64'], {
    cwd: ctx.directory,
    env: { ...ctx.env, GITHUB_OUTPUT: ctx.output },
  });

  const sums = readFileSync(join(ctx.directory, 'dist', 'SHA256SUMS'), 'utf8');

  expect({
    exitCode: built.exitCode,
    listed: sums
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split(/\s+/u)[1]),
    output: readFileSync(ctx.output, 'utf8'),
  }).toStrictEqual({
    exitCode: 0,
    listed: ['atc-gateway-linux-x64', 'atc-linux-x64'],
    output: `sha256sums=${createHash('sha256').update(sums).digest('hex')}\n`,
  });
});
