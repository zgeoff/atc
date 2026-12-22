import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ansi } from '@atc/core';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { waitFor } from '@zgeoff/testing';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

// Boots the real client with a module loaded before it, which breaks the client on SIGUSR2.
async function setupTest(breakage: string) {
  const tui = startTUIHarness({ createStateDB: createMigratedStateDB });
  const preload = join(tui.home, 'break-client.ts');

  writeFileSync(preload, `process.on('SIGUSR2', async () => {\n${breakage}\n});\n`);

  Object.assign(tui.env, { BUN_OPTIONS: `--preload=${preload}` });

  const client = tui.boot();

  await tui.waitFor('no sessions');

  tui.reset();

  return { tui, client };
}

test('it restores the terminal and exits 1 on an unhandled rejection', async () => {
  const ctx = await setupTest("void Promise.reject(new Error('the late step failed'));");

  process.kill(ctx.client.pid, 'SIGUSR2');

  const exitCode = await ctx.tui.waitForExit();

  await waitFor(() => {
    expect(ctx.tui.read()).toInclude('the late step failed');
  });

  expect(exitCode).toBe(1);
  expect(ctx.tui.read()).toInclude(ansi.altScreenOff);
});

test('it quits with the reason when the terminal takes no more output', async () => {
  // Bun opens the terminal again for its stdout, so each descriptor past stderr that holds one is
  // replaced with a read-only file, which refuses a write.
  const ctx = await setupTest(`
    const { closeSync, openSync } = await import('node:fs');
    const { isatty } = await import('node:tty');

    for (const fd of [1, ...Array.from({ length: 30 }, (_, index) => index + 3)]) {
      if (isatty(fd)) {
        closeSync(fd);
        openSync('/dev/null', 'r');
      }
    }

    process.stdout.write('one more frame');
  `);

  process.kill(ctx.client.pid, 'SIGUSR2');

  const exitCode = await ctx.tui.waitForExit();

  await waitFor(
    () => {
      expect(ctx.tui.read()).toInclude('atc: the terminal takes no more output (EBADF)');
    },
    { timeoutMs: 1000 },
  );

  expect(exitCode).toBe(1);
});
