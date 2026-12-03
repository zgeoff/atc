import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AdapterEvent } from '@atc/protocol';
import { createStateStore } from '@atc/store';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionHookApplier } from './create-session-hook-applier';
import type { Session } from './session';

interface SetupTestConfig {
  readonly hooks: Readonly<Record<string, readonly Readonly<AdapterEvent>[]>>;
  readonly session: Session;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-hook-applier-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await createStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const adapter = buildStubHarnessAdapter({ id: 'codex', hooks: config.hooks });
  const provider = buildStubMemoryProvider({ remote: true });
  const writes: string[] = [];

  const applier = createSessionHookApplier({
    registry: {
      sessions: [config.session],
      watchedIDs: new Set(),
      findSessionAdapter: () => adapter,
      findProvider: () => provider,
      findExecutionRefusal: () => null,
      requireExecution: () => {
        throw new Error('no execution in this test');
      },
    },
    fleet: {
      emitChange: () => {},
      tryWriteFleet: (id) => {
        writes.push(id);

        return Promise.resolve(true);
      },
      tryUpdateFleetEntry: () => Promise.resolve(true),
    },
    store,
    callbacks: { onEvent: () => {}, findRecords: () => null, log: () => {} },
  });

  return { applier, writes };
}

test('it keeps the first reported log session of a remote session when a later report repeats the id it holds', async () => {
  const session = buildMockSession({
    id: toSessionID('remote-codex'),
    agent: 'codex',
    agentSessionID: toAgentSessionID('a-known'),
  });

  const ctx = await setupTest({
    session,
    hooks: {
      SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-first') }],
      UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-known') }],
    },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });
  ctx.applier.applyHook({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await waitFor(() => {
    expect(session.agentSessionID).toBe(toAgentSessionID('a-first'));
  });

  expect(session.logAgentSessionID).toBe(toAgentSessionID('a-first'));
});

test('it keeps the locked log session of a remote session when a second report names another', async () => {
  const session = buildMockSession({ id: toSessionID('remote-codex'), agent: 'codex' });

  const ctx = await setupTest({
    session,
    hooks: {
      SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-first') }],
      UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-second') }],
    },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });
  ctx.applier.applyHook({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await waitFor(() => {
    expect(ctx.writes).toHaveLength(2);
  });

  expect(session.logAgentSessionID).toBe(toAgentSessionID('a-first'));
});
