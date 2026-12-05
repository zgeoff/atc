import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';

// The packer is a stand-in that tars a manifest for the package it is asked for and prints the
// tarball's path, as scripts/pack-contract.ts does.
function setupTest() {
  const temporaryDirectory = createTempDir('pack-npm-tarballs-');
  const directory = temporaryDirectory.path;

  mkdirSync(join(directory, 'scripts'));

  symlinkSync(
    join(import.meta.dir, 'pack-npm-tarballs.sh'),
    join(directory, 'scripts', 'pack-npm-tarballs.sh'),
  );

  const packer = `import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv;
const out = args[args.indexOf('--out') + 1];
const name = args[args.indexOf('--package') + 1];
const staged = join(out, 'stage', 'package');
mkdirSync(staged, { recursive: true });
writeFileSync(join(staged, 'package.json'), JSON.stringify({ name: '@example/' + name, version: '3.1.0' }));
const tarball = join(out, name + '-3.1.0.tgz');
Bun.spawnSync(['tar', '-czf', tarball, '-C', join(out, 'stage'), 'package']);
console.log(tarball);
`;

  return {
    directory,
    tarballs: join(directory, 'tarballs'),
    output: join(directory, 'github-output'),
    packer,
  };
}

test('it packs the contract, then the client, and outputs each tarball with its SHA-256', async () => {
  const ctx = setupTest();

  await Bun.write(join(ctx.directory, 'scripts', 'pack-contract.ts'), ctx.packer);
  await Bun.write(ctx.output, '');

  const packed = await run(['bash', join(ctx.directory, 'scripts/pack-npm-tarballs.sh')], {
    env: { ...process.env, TARBALLS: ctx.tarballs, GITHUB_OUTPUT: ctx.output },
  });

  const line = readFileSync(ctx.output, 'utf8').trim();
  const entries: unknown = JSON.parse(line.replace(/^packed=/u, ''));

  const digest = (name: string) =>
    createHash('sha256')
      .update(readFileSync(join(ctx.tarballs, name, `${name}-3.1.0.tgz`)))
      .digest('hex');

  expect(packed.exitCode).toBe(0);

  expect(entries).toStrictEqual([
    {
      folder: 'packages/contract',
      name: '@example/contract',
      version: '3.1.0',
      file: 'contract/contract-3.1.0.tgz',
      sha256: digest('contract'),
    },
    {
      folder: 'packages/client',
      name: '@example/client',
      version: '3.1.0',
      file: 'client/client-3.1.0.tgz',
      sha256: digest('client'),
    },
  ]);
});

test('it refuses to run without a folder for the tarballs', async () => {
  const ctx = setupTest();

  const packed = await run(['bash', join(ctx.directory, 'scripts/pack-npm-tarballs.sh')], {
    env: { ...process.env, TARBALLS: '' },
  });

  expect(packed.exitCode).not.toBe(0);
  expect(packed.stderr).toInclude('TARBALLS is not set');
});
