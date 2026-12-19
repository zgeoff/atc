import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { waitForExitSync } from './wait-for-exit-sync';

test.skipIf(process.platform !== 'linux')(
  'it returns only once a child the event loop has not reaped exits',
  () => {
    const marker = join(createTempDir('atc-wait-exit-').path, 'finished');
    const child = Bun.spawn(['sh', '-c', 'sleep 0.2; : > "$1"', 'sh', marker]);

    waitForExitSync(child.pid);

    expect({ finished: existsSync(marker), exitCode: child.exitCode }).toStrictEqual({
      finished: true,
      exitCode: null,
    });
  },
);

test.skipIf(process.platform !== 'linux')(
  'it returns for a process that is already gone',
  async () => {
    const child = Bun.spawn(['true']);

    await child.exited;

    expect(() => {
      waitForExitSync(child.pid);
    }).not.toThrow();
  },
);

test.skipIf(process.platform !== 'linux')(
  'it throws for a process that runs past the deadline',
  () => {
    const child = Bun.spawn(['sleep', '30']);

    registerTestCleanup(() => {
      child.kill('SIGKILL');
    });

    expect(() => {
      waitForExitSync(child.pid);
    }).toThrowWithMessage(Error, /still ran after 2000 ms/u);
  },
);

test.skipIf(process.platform === 'linux')('it throws off Linux, which has no /proc', () => {
  expect(() => {
    waitForExitSync(process.pid);
  }).toThrowWithMessage(Error, /reads \/proc/u);
});
