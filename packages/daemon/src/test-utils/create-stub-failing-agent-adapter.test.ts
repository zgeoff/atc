import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubFailingAgentAdapter } from './create-stub-failing-agent-adapter';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-failing-adapter-');

  return { directory: temporaryDirectory.path };
}

test('it plans the first spawn with the first plan', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 1,
    ready: null,
  });

  expect(stub.adapter.planSpawn({ prompt: '', resume: false })).toStrictEqual({
    bin: 'first',
    args: [],
  });
});

test('it plans every spawn after the first with the later plan', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 1,
    ready: null,
  });

  stub.adapter.planSpawn({ prompt: '', resume: false });

  const plans = [
    stub.adapter.planSpawn({ prompt: '', resume: false }),
    stub.adapter.planSpawn({ prompt: '', resume: false }),
  ];

  expect(plans).toStrictEqual([
    { bin: 'later', args: [] },
    { bin: 'later', args: [] },
  ]);
});

test('it counts the spawns it planned', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 1,
    ready: null,
  });

  stub.adapter.planSpawn({ prompt: '', resume: false });
  stub.adapter.planSpawn({ prompt: '', resume: false });

  expect(stub.countPlans()).toBe(2);
});

test('it finds no headless capability before the first spawn is planned', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 1,
    ready: null,
  });

  expect(stub.adapter.headless).toBeNull();
});

test('it throws from the first headless capability read once the first spawn is planned', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 2,
    ready: null,
  });

  stub.adapter.planSpawn({ prompt: '', resume: false });

  expect(() => stub.adapter.headless).toThrowWithMessage(
    Error,
    'adapter failed after the process started',
  );
});

test('it throws from the second headless capability read when the config holds two', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 2,
    ready: null,
  });

  stub.adapter.planSpawn({ prompt: '', resume: false });

  await Promise.allSettled([Promise.try(() => stub.adapter.headless)]);

  expect(() => stub.adapter.headless).toThrowWithMessage(
    Error,
    'adapter failed after the process started',
  );
});

test('it finds no headless capability once the failing reads the config holds are spent', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 2,
    ready: null,
  });

  stub.adapter.planSpawn({ prompt: '', resume: false });

  const firstRead = Promise.try(() => stub.adapter.headless);
  const secondRead = Promise.try(() => stub.adapter.headless);

  await Promise.allSettled([firstRead, secondRead]);

  const runner = stub.adapter.headless;

  await expect(firstRead).rejects.toThrowWithMessage(
    Error,
    'adapter failed after the process started',
  );

  await expect(secondRead).rejects.toThrowWithMessage(
    Error,
    'adapter failed after the process started',
  );

  expect(runner).toBeNull();
});

test('it fails the first read only once a process has written its pid to the ready pipe', async () => {
  const ctx = setupTest();
  const path = join(ctx.directory, 'ready');

  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 1,
    ready: { path, timeoutMs: 5000 },
  });

  stub.adapter.planSpawn({ prompt: '', resume: false });

  const writer = Bun.spawn(['bash', '-c', `echo $$ > '${path}'`]);

  registerTestCleanup(() => {
    writer.kill();
  });

  expect(() => stub.adapter.headless).toThrowWithMessage(
    Error,
    'adapter failed after the process started',
  );

  expect(stub.getReadyPID()).toBe(writer.pid);
});

test('it throws from the first read when no process writes the ready pipe in time', async () => {
  const ctx = setupTest();
  const path = join(ctx.directory, 'ready');

  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 1,
    ready: { path, timeoutMs: 1 },
  });

  stub.adapter.planSpawn({ prompt: '', resume: false });

  expect(() => stub.adapter.headless).toThrowWithMessage(
    Error,
    `no process wrote ${path} within 1ms`,
  );
});

test('it refuses to return a ready pid before any process has written one', async () => {
  const stub = await createStubFailingAgentAdapter({
    firstPlan: { bin: 'first', args: [] },
    laterPlan: { bin: 'later', args: [] },
    failedReads: 1,
    ready: null,
  });

  expect(() => stub.getReadyPID()).toThrowWithMessage(
    Error,
    'no process has written its pid to the ready pipe',
  );
});
