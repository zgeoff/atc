import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-run-listener-');

  // The listener refuses to start without a token file.
  writeFileSync(join(temporaryDirectory.path, 'gateway-token'), `${'a'.repeat(32)}\n`);

  const subprocess = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, '..', '..', 'daemon', 'src', 'test-utils', 'run-listener-daemon.ts'),
    ],
    {
      env: { ...process.env, ATC_TEST_DIR: temporaryDirectory.path },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  registerTestCleanup(async () => {
    subprocess.kill();

    await subprocess.exited;
  });

  const stderr: string[] = [];

  ignoreRejection(
    (async () => {
      for await (const chunk of subprocess.stderr.pipeThrough(new TextDecoderStream())) {
        stderr.push(chunk);
      }
    })(),
    'a read that fails leaves the text short, which the wait for it reports',
  );

  const read = await subprocess.stdout.getReader().read();

  const printed = new TextDecoder().decode(read.value);

  return { subprocess, printed, stderr, directory: temporaryDirectory.path };
}

test('it stops with exit code 0 on SIGTERM', async () => {
  const ctx = await setupTest();

  ctx.subprocess.kill('SIGTERM');

  const exitCode = await ctx.subprocess.exited;

  expect(exitCode).toBe(0);
});
