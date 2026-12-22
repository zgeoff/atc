import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { probeHeldSocket } from './probe-held-socket';

function setupTest() {
  return { path: join(createTempDir('atc-probe-held-socket-').path, 'atc.sock') };
}

test('it finds a socket held while a process listens on it', async () => {
  const ctx = setupTest();
  const listener = Bun.listen({ unix: ctx.path, socket: { data() {} } });

  registerTestCleanup(() => {
    listener.stop(true);
  });

  await expect(probeHeldSocket(ctx.path)).resolves.toBeTrue();
});

test('it finds a path with no file free', async () => {
  const ctx = setupTest();

  await expect(probeHeldSocket(ctx.path)).resolves.toBeFalse();
});

test('it finds a file that no process listens on free', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.path, '');

  await expect(probeHeldSocket(ctx.path)).resolves.toBeFalse();
});
