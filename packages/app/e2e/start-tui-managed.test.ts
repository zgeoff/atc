import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startDaemon } from '@atc/daemon';
import { buildTestStoreOptions } from '@atc/daemon/test-utils/build-test-store-options';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { registerTestCleanup } from '@zgeoff/testing';
import { createHostServices } from '../src/daemon/create-host-services';
import { buildLocalTarget } from '../src/test-utils/build-local-target';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

function setupTest() {
  return startTUIHarness({ createStateDB: createMigratedStateDB });
}

test('it waits for a managed daemon instead of starting one while the unit is down', async () => {
  const ctx = setupTest();
  const unitDir = join(ctx.home, '.config', 'systemd', 'user');

  mkdirSync(unitDir, { recursive: true });
  writeFileSync(join(unitDir, 'atc-daemon.service'), '[Service]\nExecStart=atc daemon\n');

  ctx.reset();
  ctx.boot();

  await ctx.waitFor('waiting for atc-daemon.service');

  expect(existsSync(ctx.paths.daemonRecordFile)).toBe(false);

  const daemon = await startDaemon({
    legacyBrokerPlaceholders: [],
    socketPath: ctx.paths.daemonSocketPath,
    reporterSocketPath: ctx.paths.socketPath,
    ...buildTestStoreOptions(ctx.paths.dbFile),
    statusPath: ctx.paths.statusFile,
    build: createHostServices().build,
    targets: [buildLocalTarget()],
    adapter: buildMockAgentAdapter(),
  });

  registerTestCleanup(() => daemon.stop());

  await ctx.waitFor('no session');

  expect(ctx.read()).toInclude('atc');
});

test('it starts a daemon when no user unit manages it', async () => {
  const ctx = setupTest();

  ctx.boot();

  await ctx.waitFor('no session');

  expect(existsSync(ctx.paths.dbFile)).toBe(true);
});
