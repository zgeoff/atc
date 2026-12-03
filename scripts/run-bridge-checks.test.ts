import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';

// npm and bun are stand-ins that log their arguments, one call a line, to one file.
function setupTest() {
  const temporaryDirectory = createTempDir('run-bridge-checks-');
  const directory = temporaryDirectory.path;
  const bin = join(directory, 'bin');
  const calls = join(directory, 'calls');

  mkdirSync(join(directory, 'scripts'));

  symlinkSync(
    join(import.meta.dir, 'run-bridge-checks.sh'),
    join(directory, 'scripts', 'run-bridge-checks.sh'),
  );

  for (const program of ['npm', 'bun']) {
    createStubBin(bin, program, {
      script: `#!/bin/sh\nprintf '%s %s\\n' ${program} "$*" >> '${calls}'\n`,
    });
  }

  return {
    directory,
    calls,
    env: { ...process.env, PATH: `${bin}:${process.env['PATH'] ?? ''}` },
  };
}

test('it installs both CLIs at pinned versions, then runs the three bridge checks in order', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.calls, '');

  const checked = await run(['bash', join(ctx.directory, 'scripts/run-bridge-checks.sh')], {
    env: ctx.env,
  });

  expect({
    exitCode: checked.exitCode,
    calls: readFileSync(ctx.calls, 'utf8').split('\n'),
  }).toStrictEqual({
    exitCode: 0,
    calls: [
      expect.stringMatching(
        /^npm install --global @anthropic-ai\/claude-code@\d+\.\d+\.\d+ @openai\/codex@\d+\.\d+\.\d+$/u,
      ),
      'bun run check:atc-bridge-drift',
      'bun run test:atc-bridge',
      'bun run test:codex',
      '',
    ],
  });
});

test('it runs only scripts that package.json holds', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.calls, '');

  await run(['bash', join(ctx.directory, 'scripts/run-bridge-checks.sh')], { env: ctx.env });

  const manifestJSON: unknown = await Bun.file(join(import.meta.dir, '..', 'package.json')).json();

  const manifest = z.object({ scripts: z.record(z.string(), z.string()) }).parse(manifestJSON);

  const called = readFileSync(ctx.calls, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('bun run '))
    .map((line) => line.replace('bun run ', ''));

  expect(called).toSatisfyAll((name: string) => name in manifest.scripts);
});
