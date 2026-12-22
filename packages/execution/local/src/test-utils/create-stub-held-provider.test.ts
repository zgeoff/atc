import { expect, test } from 'bun:test';
import type { HarnessSpec } from '@atc/plugin-api';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubHeldProvider } from './create-stub-held-provider';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-stub-held-provider-');

  return { directory: temporaryDirectory.path };
}

test('it records the host of each preparation in the order it began', () => {
  const stub = createStubHeldProvider();

  ignoreRejection(
    stub.provider.prepareHost({ host: 'h1', daemonID: 'd1' }),
    'the test checks only the order the preparations began in',
  );

  ignoreRejection(
    stub.provider.prepareHost({ host: 'h2', daemonID: 'd1' }),
    'the test checks only the order the preparations began in',
  );

  expect(stub.prepares).toStrictEqual(['h1', 'h2']);
});

test('it finishes a held host preparation once its host is released', async () => {
  const stub = createStubHeldProvider();
  const preparing = stub.provider.prepareHost({ host: 'h1', daemonID: 'd1' });

  stub.release('h1');

  await expect(preparing).resolves.toBeUndefined();
});

test('it holds the preparation of a host not yet released after an earlier one finishes', async () => {
  const stub = createStubHeldProvider();
  const second = stub.provider.prepareHost({ host: 'h2', daemonID: 'd1' });
  const first = stub.provider.prepareHost({ host: 'h1', daemonID: 'd1' });

  stub.release('h1');

  await first;

  expect(Bun.peek.status(second)).toBe('pending');
});

test('it records each harness it starts', () => {
  const ctx = setupTest();
  const stub = createStubHeldProvider();

  const spec: HarnessSpec = {
    session: 's1',
    host: 's1',
    bin: 'true',
    args: [],
    cwd: ctx.directory,
    env: {},
    cols: 80,
    rows: 24,
  };

  const harness = stub.provider.spawnHarness(spec);

  registerTestCleanup(() => {
    harness.kill();
  });

  expect(stub.harnesses).toStrictEqual([spec]);
});
