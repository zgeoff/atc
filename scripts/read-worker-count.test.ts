import { expect, test } from 'bun:test';
import { readWorkerCount } from './read-worker-count.ts';
import type { WorkerCount } from './read-worker-count.ts';

function setupTest() {
  return {
    host: {
      cores: 8,
      totalMemory: 16 * 1024 ** 3,
      procRoot: '/proc',
      cgroupRoot: '/sys/fs/cgroup',
      readText: () => Promise.resolve(undefined),
    },
  };
}

test.each<[string, Record<string, string>, WorkerCount]>([
  ['picks the default of 4 workers when TEST_WORKERS is unset', {}, { kind: 'count', count: 4 }],
  [
    'picks the default of 4 workers when TEST_WORKERS is empty',
    { TEST_WORKERS: '' },
    { kind: 'count', count: 4 },
  ],
  [
    'runs the 2 workers that TEST_WORKERS asks for',
    { TEST_WORKERS: '2' },
    { kind: 'count', count: 2 },
  ],
  [
    'refuses a TEST_WORKERS of 0 and says to set a whole number above 0',
    { TEST_WORKERS: '0' },
    { kind: 'invalid', message: 'TEST_WORKERS is 0; set it to a whole number above 0' },
  ],
])('it %s', async (_title, env, expected) => {
  const ctx = setupTest();

  const workers = await readWorkerCount({ ...ctx.host, env });

  expect(workers).toStrictEqual(expected);
});
