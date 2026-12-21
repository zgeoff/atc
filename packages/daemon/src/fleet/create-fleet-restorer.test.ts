import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createSessionManager } from '../sessions/create-session-manager';
import type { SessionRuntime } from '../sessions/create-session-runtime';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createFleetRestorer } from './create-fleet-restorer';
import type { RestoreSettled } from './restore-fleet';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-fleet-restorer-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [buildStubHarnessAdapter()],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty' }),
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const recorder = buildStubLog();

  manager.log = recorder.log;

  const runtimes = new Map<SessionID, SessionRuntime>();

  const onRestoreSettled = mock<(settled: RestoreSettled) => void>();
  const onRestoreSkipped = mock<(reason: 'disabled' | 'empty') => void>();

  const restorer = createFleetRestorer({
    manager,
    store,
    clock: buildStubClock(1_000_000),
    findRuntime: (id) => runtimes.get(id),
    recordTurnEvent: () => {},
    capMs: 30_000,
    isStopped: () => false,
    onRestoreSettled,
    onRestoreSkipped,
  });

  return {
    directory: temporaryDirectory.path,
    store,
    manager,
    lines: recorder.lines,
    onRestoreSettled,
    onRestoreSkipped,
    restorer,
  };
}

test('it registers the stored sessions and reports the restore once it settles', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-1'), cwd: ctx.directory, exited: true }),
    buildMockFleetEntry({ sessionID: toSessionID('s-2'), cwd: ctx.directory, exited: true }),
  ]);

  const restored = await ctx.restorer.runFleetRestore(80, 24);

  expect(restored).toBe(2);
  expect(ctx.manager.sessions.map((session) => session.id)).toIncludeSameMembers(['s-1', 's-2']);

  await waitFor(() => {
    expect(ctx.onRestoreSettled).toHaveBeenCalledExactlyOnceWith({
      restored: 2,
      outcome: 'finished',
    });
  });
});

test('it reports a restore of an empty stored fleet as finished with none restored', async () => {
  const ctx = await setupTest();
  const restored = await ctx.restorer.runFleetRestore(80, 24);

  expect(restored).toBe(0);

  await waitFor(() => {
    expect(ctx.onRestoreSettled).toHaveBeenCalledExactlyOnceWith({
      restored: 0,
      outcome: 'finished',
    });
  });
});

test('it restores nothing for a restore after one that registered the whole stored fleet', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-1'), cwd: ctx.directory, exited: true }),
    buildMockFleetEntry({ sessionID: toSessionID('s-2'), cwd: ctx.directory, exited: true }),
  ]);

  await ctx.restorer.runFleetRestore(80, 24);

  await waitFor(() => {
    expect(ctx.onRestoreSettled).toHaveBeenCalledOnce();
  });

  const again = await ctx.restorer.runFleetRestore(80, 24);

  expect(again).toBe(0);
  expect(ctx.manager.sessions).toHaveLength(2);
});

test('it joins a restore requested while another one runs', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-1'), cwd: ctx.directory, exited: true }),
  ]);

  const first = ctx.restorer.runFleetRestore(80, 24);
  const second = ctx.restorer.runFleetRestore(80, 24);

  expect(second).toBe(first);

  await first;

  expect(ctx.manager.sessions).toHaveLength(1);
});

test('it reports a restore that fails as failed and rejects', async () => {
  const ctx = await setupTest();

  await ctx.store.stop();

  const restored = ctx.restorer.runFleetRestore(80, 24);

  expect(restored).rejects.toThrow();

  await waitFor(() => {
    expect(ctx.onRestoreSettled).toHaveBeenCalledExactlyOnceWith({
      restored: 0,
      outcome: 'failed',
    });
  });
});

test('it skips the boot restore when the option is off', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-1'), cwd: ctx.directory, exited: true }),
  ]);

  await ctx.restorer.startBootRestore(false);

  expect(ctx.onRestoreSkipped).toHaveBeenCalledExactlyOnceWith('disabled');
  expect(ctx.manager.sessions).toBeEmpty();
});

test('it skips the boot restore of an empty stored fleet', async () => {
  const ctx = await setupTest();

  await ctx.restorer.startBootRestore(true);

  expect(ctx.onRestoreSkipped).toHaveBeenCalledExactlyOnceWith('empty');
});

test('it logs a stored fleet it cannot read at boot and resolves', async () => {
  const ctx = await setupTest();

  await ctx.store.stop();
  await ctx.restorer.startBootRestore(true);

  expect(ctx.lines).toSatisfyAny((line: string) =>
    line.startsWith('atc could not restore the fleet ('),
  );

  expect(ctx.onRestoreSkipped).not.toHaveBeenCalled();
  expect(ctx.onRestoreSettled).not.toHaveBeenCalled();
});

test('it restores the stored fleet at boot when the option is on', async () => {
  const ctx = await setupTest();

  await ctx.store.writeFleet([
    buildMockFleetEntry({ sessionID: toSessionID('s-1'), cwd: ctx.directory, exited: true }),
  ]);

  await ctx.restorer.startBootRestore(true);

  await waitFor(() => {
    expect(ctx.onRestoreSettled).toHaveBeenCalledExactlyOnceWith({
      restored: 1,
      outcome: 'finished',
    });
  });

  expect(ctx.onRestoreSkipped).not.toHaveBeenCalled();
});
