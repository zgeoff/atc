import { expect, test } from 'bun:test';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { seedInterruptedKeyedSpawn } from './seed-interrupted-keyed-spawn';
import { startTestDaemon } from './start-test-daemon';

test('it leaves a claim that a daemon answers a retried spawn under the key with as interrupted', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-seed-interrupted-',
    options: async (paths) => {
      await seedInterruptedKeyedSpawn(paths, {
        params: { cwd: paths.directory, cols: 80, rows: 24, idempotencyKey: 'k-1' },
        key: 'k-1',
        effectRef: 'never-spawned',
      });

      return { adapter: buildMockAgentAdapter() };
    },
  });

  const spawned = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    idempotencyKey: 'k-1',
  });

  await expect(spawned).rejects.toThrow(
    expect.objectContaining({ code: 'outcome_unknown', data: { effectRef: 'never-spawned' } }),
  );
});
