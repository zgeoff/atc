import { expect, test } from 'bun:test';
import { readWorkerCount } from './read-worker-count.ts';
import type { WorkerCount } from './read-worker-count.ts';

// The host has 8 cores and 16 GiB with no cgroup cap, so the default is the 4-worker maximum.
function setupTest(env: Readonly<Record<string, string | undefined>>) {
  return {
    sources: {
      env,
      cores: 8,
      totalMemory: 16 * 1024 ** 3,
      procRoot: '/proc',
      cgroupRoot: '/sys/fs/cgroup',
      readText: () => Promise.resolve(undefined),
    },
  };
}

test.each<[string, Record<string, string>, WorkerCount]>([
  ['no TEST_WORKERS', {}, { kind: 'count', count: 4 }],
  ['an empty TEST_WORKERS', { TEST_WORKERS: '' }, { kind: 'count', count: 4 }],
  ['a TEST_WORKERS of 2', { TEST_WORKERS: '2' }, { kind: 'count', count: 2 }],
  [
    'a TEST_WORKERS of 0',
    { TEST_WORKERS: '0' },
    { kind: 'invalid', message: 'TEST_WORKERS is 0; set it to a whole number above 0' },
  ],
])('it reads the worker count from %s', async (_label, env, expected) => {
  const ctx = setupTest(env);

  const workers = await readWorkerCount(ctx.sources);

  expect(workers).toStrictEqual(expected);
});
