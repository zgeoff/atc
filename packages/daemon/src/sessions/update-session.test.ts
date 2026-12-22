import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import { createBackgroundWork } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { buildRecordSubject } from './build-record-subject';
import { createPublishedRecords } from './create-published-records';
import { updateSession } from './update-session';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-update-session-');

  const store = await openTestStateStore(join(temporaryDirectory.path, 'atc.db'));

  registerTestCleanup(() => store.stop());

  const records = createPublishedRecords({
    store,
    daemonID: store.daemonID,
    localDir: join(temporaryDirectory.path, 'records'),
    ghBin: 'gh',
    now: () => Date.parse('2026-10-08T09:30:00.000Z'),
  });

  const provider = buildStubMemoryProvider({
    kind: 'box',
    remote: true,
    guest: { directory: '/srv/box-guest', atc: null },
  });

  const fleet = {
    emitChange: () => {},
    tryWriteFleet: () => Promise.resolve(true),
    writeStatus: () => {},
  };

  const background = createBackgroundWork({ onError: console.error });

  return { store, records, provider, fleet, background };
}

test('it places the record copy on a remote host without a host lifecycle when a person renames the session', async () => {
  const ctx = await setupTest();

  const session = buildMockSession({
    id: toSessionID('s-remote'),
    name: 'login fix',
    target: 'box',
    cwd: '/work/app',
    vm: 'none',
  });

  await ctx.records.createRecord(
    {
      session: session.id,
      target: 'box',
      name: 'login fix',
      transcriptPath: null,
      provider: ctx.provider,
      host: session.hostKey,
      directory: '/work/app',
      workspace: null,
    },
    null,
    { spawner: null, scratch: null },
  );

  updateSession(
    {
      registry: {
        sessions: [session],
        requireExecution: () => ({ provider: ctx.provider, identity: 'test:box' }),
      },
      fleet: ctx.fleet,
      callbacks: {
        onEvent: () => {},
        findRecords: () => ctx.records,
        log: () => {},
        background: ctx.background,
      },
    },
    session.id,
    { name: 'cart rework' },
  );

  const placed = await waitFor(() => {
    const copy = ctx.provider.commands.findLast((command) => command.argv[5] === 's-remote.json');

    expect(ctx.provider.commands).toHaveLength(4);

    return copy;
  });

  expect(placed?.argv.at(-1)).toInclude('"name": "cart rework"');
});

test('it stores a rename of a session whose remote host sleeps and places the copy at the next harness start', async () => {
  const ctx = await setupTest();

  const session = buildMockSession({
    id: toSessionID('s-asleep'),
    name: 'login fix',
    target: 'box',
    cwd: '/work/app',
    vm: 'asleep',
  });

  await ctx.records.createRecord(
    {
      session: session.id,
      target: 'box',
      name: 'login fix',
      transcriptPath: null,
      provider: ctx.provider,
      host: session.hostKey,
      directory: '/work/app',
      workspace: null,
    },
    null,
    { spawner: null, scratch: null },
  );

  updateSession(
    {
      registry: {
        sessions: [session],
        requireExecution: () => ({ provider: ctx.provider, identity: 'test:box' }),
      },
      fleet: ctx.fleet,
      callbacks: {
        onEvent: () => {},
        findRecords: () => ctx.records,
        log: () => {},
        background: ctx.background,
      },
    },
    session.id,
    { name: 'cart rework' },
  );

  await waitFor(async () => {
    const stored = await ctx.store.readPublishedRecord(session.id);

    expect(stored?.name).toBe('cart rework');
  });

  const commandsWhileAsleep = ctx.provider.commands.length;

  await ctx.records.restoreCopy(buildRecordSubject(session, ctx.provider));

  expect(commandsWhileAsleep).toBe(2);
  expect(ctx.provider.commands).toHaveLength(4);

  expect(
    ctx.provider.commands.findLast((command) => command.argv[5] === 's-asleep.json')?.argv.at(-1),
  ).toInclude('"name": "cart rework"');
});
