import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AdapterEvent } from '@atc/protocol';
import { buildMockMessageRecord } from '@atc/store/test-utils/build-mock-message-record';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { createBackgroundWork } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionHookApplier } from './create-session-hook-applier';
import type { Session } from './session';

interface SetupTestConfig {
  readonly hooks: Readonly<Record<string, readonly Readonly<AdapterEvent>[]>>;
  readonly sessions: readonly Session[];
  readonly remote: boolean;
  readonly takesSessionID?: boolean;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-hook-applier-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const adapter = buildStubHarnessAdapter({
    id: 'codex',
    hooks: config.hooks,
    ...(config.takesSessionID === undefined ? {} : { takesSessionID: config.takesSessionID }),
  });

  const provider = buildStubMemoryProvider({ remote: config.remote });
  const writes: string[] = [];
  const rowUpdates: unknown[] = [];
  const logs: string[] = [];

  const applier = createSessionHookApplier({
    registry: {
      sessions: [...config.sessions],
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
      tryUpdateFleetEntry: (id, update) => {
        rowUpdates.push({ id, update });

        return Promise.resolve(true);
      },
    },
    store,
    callbacks: {
      onEvent: () => {},
      findRecords: () => null,
      log: (line) => {
        logs.push(line);
      },
      background: createBackgroundWork({ onError: (error) => logs.push(String(error)) }),
    },
  });

  return { applier, writes, rowUpdates, logs, store };
}

test('it keeps the first reported log session of a remote session when a later report repeats the id it holds', async () => {
  const session = buildMockSession({
    id: toSessionID('remote-codex'),
    agent: 'codex',
    agentSessionID: toAgentSessionID('a-known'),
  });

  const ctx = await setupTest({
    sessions: [session],
    remote: true,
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

test('it moves the messages of a gone session along when a remote session changes conversation', async () => {
  const session = buildMockSession({
    id: toSessionID('remote-codex'),
    agent: 'codex',
    agentSessionID: toAgentSessionID('a-old'),
  });

  const ctx = await setupTest({
    sessions: [session],
    remote: true,
    hooks: {
      SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-new') }],
    },
  });

  const record = buildMockMessageRecord({
    atcID: toSessionID('s-gone'),
    agentSessionID: toAgentSessionID('a-old'),
  });

  await ctx.store.writeMessage(record);

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(async () => {
    const moved = await ctx.store.readMessage(record.id, {
      atcID: session.id,
      agentSessionID: toAgentSessionID('a-new'),
    });

    expect(moved).toStrictEqual({ ...record, agentSessionID: toAgentSessionID('a-new') });
  });
});

test('it takes the first reported log session of a headless session whose agent takes a session id', async () => {
  const session = buildMockSession({ id: toSessionID('headless-claude'), mode: 'headless' });

  const ctx = await setupTest({
    sessions: [session],
    remote: false,
    takesSessionID: true,
    hooks: {
      UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-first') }],
    },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await waitFor(() => {
    expect(session.logAgentSessionID).toBe(toAgentSessionID('a-first'));
  });
});

test('it keeps the locked log session of a remote session when a second report names another', async () => {
  const session = buildMockSession({ id: toSessionID('remote-codex'), agent: 'codex' });

  const ctx = await setupTest({
    sessions: [session],
    remote: true,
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

test('it takes no log session from a first report that names the agent session another session on the same host holds', async () => {
  const session = buildMockSession({ id: toSessionID('local-codex'), agent: 'codex' });

  const other = buildMockSession({
    id: toSessionID('other-codex'),
    agent: 'codex',
    agentSessionID: toAgentSessionID('a-other'),
  });

  const ctx = await setupTest({
    sessions: [session, other],
    remote: false,
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-other') }] },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(session.agentSessionID).toBe(toAgentSessionID('a-other'));
  });

  expect(session.logAgentSessionID).toBeUndefined();
});

test('it takes no log session from a later report once the first report of a remote session was refused', async () => {
  const session = buildMockSession({ id: toSessionID('remote-codex'), agent: 'codex' });

  const elsewhere = buildMockSession({
    id: toSessionID('elsewhere-codex'),
    agent: 'codex',
    agentSessionID: toAgentSessionID('a-first'),
    hostKey: toSessionID('other-host'),
  });

  const ctx = await setupTest({
    sessions: [session, elsewhere],
    remote: true,
    hooks: {
      SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-first') }],
      UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-second') }],
    },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(ctx.logs).toSatisfyAny((line: string) => line.includes('atc reads no log'));
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });

  await waitFor(() => {
    expect(session.agentSessionID).toBe(toAgentSessionID('a-second'));
  });

  expect(session.logAgentSessionID).toBeUndefined();
});

test('it saves the log session of a first report that repeats the id the session holds in its own row alone', async () => {
  const session = buildMockSession({
    id: toSessionID('restored-codex'),
    agent: 'codex',
    agentSessionID: toAgentSessionID('a-held'),
  });

  const ctx = await setupTest({
    sessions: [session],
    remote: false,
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-held') }] },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(ctx.rowUpdates).toContainEqual({
      id: session.id,
      update: { logAgentSessionID: toAgentSessionID('a-held') },
    });
  });

  expect(ctx.writes).toStrictEqual([]);
});

test('it gives the log session to at most one of two remote sessions that first report the same id together', async () => {
  const first = buildMockSession({ id: toSessionID('remote-a'), agent: 'codex' });
  const second = buildMockSession({ id: toSessionID('remote-b'), agent: 'codex' });

  const ctx = await setupTest({
    sessions: [first, second],
    remote: true,
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-shared') }] },
  });

  ctx.applier.applyHook({ atcId: first.id, event: 'SessionStart', payload: {} });
  ctx.applier.applyHook({ atcId: second.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(ctx.logs).toSatisfyAny((line: string) => line.includes('atc reads no log'));
  });

  expect([first.logAgentSessionID, second.logAgentSessionID]).toIncludeAnyMembers([undefined]);
});

test("it saves a refused first report in the session's row", async () => {
  const session = buildMockSession({ id: toSessionID('local-codex'), agent: 'codex' });

  const other = buildMockSession({
    id: toSessionID('other-codex'),
    agent: 'codex',
    agentSessionID: toAgentSessionID('a-other'),
  });

  const ctx = await setupTest({
    sessions: [session, other],
    remote: false,
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-other') }] },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(ctx.rowUpdates).toContainEqual({ id: session.id, update: { logReportTaken: true } });
  });
});

test('it saves that the first report was taken before it checks who holds the id', async () => {
  const session = buildMockSession({ id: toSessionID('local-codex'), agent: 'codex' });

  const ctx = await setupTest({
    sessions: [session],
    remote: false,
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-first') }] },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  expect(ctx.rowUpdates).toContainEqual({ id: session.id, update: { logReportTaken: true } });
});

test("it takes the log of a principal's session from the report that says a conversation began", async () => {
  const session = buildMockSession({
    id: toSessionID('local-codex'),
    agent: 'codex',
    spawnerPrincipal: 'service:ledger',
  });

  const ctx = await setupTest({
    sessions: [session],
    remote: false,
    hooks: {
      UserPromptSubmit: [{ kind: 'working', agentSessionID: toAgentSessionID('a-first') }],
      SessionStart: [
        { kind: 'started', agentSessionID: toAgentSessionID('a-first'), isNewConversation: true },
      ],
    },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'UserPromptSubmit', payload: {} });
  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  await waitFor(() => {
    expect(session.logAgentSessionID).toBe(toAgentSessionID('a-first'));
  });
});

test("it takes no log for a principal's session whose first report names an older conversation", async () => {
  const session = buildMockSession({
    id: toSessionID('local-codex'),
    agent: 'codex',
    spawnerPrincipal: 'service:ledger',
  });

  const ctx = await setupTest({
    sessions: [session],
    remote: false,
    hooks: { SessionStart: [{ kind: 'started', agentSessionID: toAgentSessionID('a-old') }] },
  });

  ctx.applier.applyHook({ atcId: session.id, event: 'SessionStart', payload: {} });

  expect(session.logReportTaken).toBeTrue();
  expect(ctx.logs).toContainEqual(expect.stringContaining('which it did not start'));
  expect(session.logAgentSessionID).toBeUndefined();
  expect(ctx.rowUpdates).toContainEqual({ id: session.id, update: { logReportTaken: true } });
});

test("it takes no log for a principal's headless session whose turn resumed a conversation", async () => {
  const session = buildMockSession({
    id: toSessionID('headless-claude'),
    mode: 'headless',
    spawnerPrincipal: 'service:ledger',
  });

  const ctx = await setupTest({ sessions: [session], remote: false, hooks: {} });

  ctx.applier.takeReportedLogSession(session.id, {
    agentSessionID: toAgentSessionID('a-old'),
    origin: 'existing',
  });

  expect(session.logReportTaken).toBeTrue();
  expect(ctx.logs).toContainEqual(expect.stringContaining('which it did not start'));
  expect(session.logAgentSessionID).toBeUndefined();
});
