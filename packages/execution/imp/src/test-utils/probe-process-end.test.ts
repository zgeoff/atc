import { expect, test } from 'bun:test';
import { registerTestCleanup } from '@zgeoff/testing';
import { probeProcessEnd } from './probe-process-end';

function setupTest() {
  const subprocess = Bun.spawn(['sleep', '30']);

  registerTestCleanup(async () => {
    subprocess.kill('SIGKILL');

    await subprocess.exited;
  });

  return { subprocess };
}

test('it answers that a process that is gone has ended', async () => {
  const ctx = setupTest();

  ctx.subprocess.kill('SIGKILL');

  await ctx.subprocess.exited;

  expect(probeProcessEnd(ctx.subprocess.pid, 2000)).toBeTrue();
});

test('it answers that a process still runs once the timeout passes', () => {
  const ctx = setupTest();

  expect(probeProcessEnd(ctx.subprocess.pid, 5)).toBeFalse();
});
