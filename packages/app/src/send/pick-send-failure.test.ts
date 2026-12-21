import { expect, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import type { AdapterEvent } from '@atc/protocol';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { pickSendFailure } from './pick-send-failure';

async function setupTest() {
  const clock = buildStubClock(Date.parse('2026-01-01T00:00:00.000Z'));
  const sweepClock = buildStubClock(0);

  const daemon = await startTestDaemon({
    prefix: 'atc-event-sweep-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        planHookEvents: (hook) => ({
          events: [
            {
              kind:
                new Map<string, AdapterEvent['kind']>([
                  ['SessionStart', 'started'],
                  ['Stop', 'done'],
                ]).get(hook.event) ?? 'heartbeat',
            },
          ],
        }),
      }),
      clock,
      eventSweepClock: sweepClock,
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  return { clock, sweepClock, daemon, sessionID, store };
}

test.each([
  {
    title: 'no_such_session on a send',
    code: 'no_such_session',
    stage: 'send',
    exit: 3,
    as: 'no_such_session',
  },
  {
    title: 'outcome_unknown on a local send',
    code: 'outcome_unknown',
    stage: 'send',
    exit: 5,
    as: 'outcome_unknown',
  },
  {
    title: 'outcome_unknown on a remote send',
    code: 'outcome_unknown',
    stage: 'send',
    remote: true,
    exit: 6,
    as: 'outcome_unknown',
  },
  {
    title: 'idempotency_conflict',
    code: 'idempotency_conflict',
    stage: 'send',
    exit: 6,
    as: 'idempotency_conflict',
  },
  {
    title: 'internal on a closed connection',
    code: 'internal',
    stage: 'send',
    closed: true,
    exit: 4,
    as: 'unreachable',
  },
  {
    title: 'internal on an open connection',
    code: 'internal',
    stage: 'send',
    exit: 1,
    as: 'internal',
  },
  { title: 'session_dead', code: 'session_dead', stage: 'send', exit: 1, as: 'session_dead' },
  { title: 'unsupported', code: 'unsupported', stage: 'send', exit: 1, as: 'unsupported' },
  { title: 'unauthorized', code: 'unauthorized', stage: 'send', exit: 1, as: 'unauthorized' },
  { title: 'bad_args on a send', code: 'bad_args', stage: 'send', exit: 1, as: 'bad_args' },
  {
    title: 'bad_args on the read that settles a local send',
    code: 'bad_args',
    stage: 'recover',
    exit: 5,
    as: 'outcome_unknown',
  },
  {
    title: 'bad_args on the read that settles a remote send',
    code: 'bad_args',
    stage: 'recover',
    remote: true,
    exit: 6,
    as: 'outcome_unknown',
  },
  {
    title: 'another refusal of the read that settles a send',
    code: 'unauthorized',
    stage: 'recover',
    exit: 6,
    as: 'outcome_unknown',
  },
  { title: 'bad_args during the wait', code: 'bad_args', stage: 'wait', exit: 1, as: 'bad_args' },
  {
    title: 'internal on a closed connection during the wait',
    code: 'internal',
    stage: 'wait',
    closed: true,
    exit: 4,
    as: 'unreachable',
  },
  {
    title: 'an error of the session list',
    code: 'unauthorized',
    stage: 'list',
    exit: 1,
    as: 'unauthorized',
  },
] as const)('it ends exit $exit as $as for $title', (row) => {
  const picked = pickSendFailure(new AtcError(row.code, 'refused'), {
    stage: row.stage,
    closed: 'closed' in row,
    remote: 'remote' in row,
  });

  expect(picked).toStrictEqual({
    kind: 'ended',
    exitCode: row.exit,
    error: { code: row.as, message: expect.toInclude('refused') },
  });
});

test.each([{ code: 'outcome_unknown' }, { code: 'internal' }] as const)(
  'it asks to read the message of the effectRef of a $code send',
  (row) => {
    const picked = pickSendFailure(new AtcError(row.code, 'refused', { effectRef: 'm-9' }), {
      stage: 'send',
      closed: false,
      remote: false,
    });

    expect(picked).toStrictEqual({ kind: 'recover', effectRef: 'm-9' });
  },
);

test('it treats an error that is no daemon error as an internal error', () => {
  const picked = pickSendFailure(new Error('boom'), {
    stage: 'send',
    closed: false,
    remote: false,
  });

  expect(picked).toStrictEqual({
    kind: 'ended',
    exitCode: 1,
    error: { code: 'internal', message: expect.toInclude('boom') },
  });
});

test('it removes expired trail rows when it starts', async () => {
  const ctx = await setupTest();

  await ctx.daemon.sendHookLines(
    { atcId: ctx.sessionID, event: 'SessionStart', payload: { session_id: 'agent-1' } },
    { atcId: ctx.sessionID, event: 'PreToolUse', payload: { session_id: 'agent-1' } },
  );

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(2);
  });

  ctx.clock.advance(40 * 24 * 60 * 60 * 1000);

  await ctx.daemon.sendHookLines({
    atcId: ctx.sessionID,
    event: 'Stop',
    payload: { session_id: 'agent-1' },
  });

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(3);
  });

  await ctx.daemon.restart();

  const rows = await ctx.store.readTrailRows();

  expect(rows.map((row) => ({ at: row.at, kind: row.kind }))).toStrictEqual([
    { at: Date.parse('2026-02-10T00:00:00.000Z'), kind: 'done' },
  ]);
});

test('it removes expired trail rows on the sweep timer', async () => {
  const ctx = await setupTest();

  await ctx.daemon.sendHookLines(
    { atcId: ctx.sessionID, event: 'SessionStart', payload: { session_id: 'agent-1' } },
    { atcId: ctx.sessionID, event: 'PreToolUse', payload: { session_id: 'agent-1' } },
  );

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(2);
  });

  ctx.clock.advance(40 * 24 * 60 * 60 * 1000);

  await ctx.daemon.sendHookLines({
    atcId: ctx.sessionID,
    event: 'Stop',
    payload: { session_id: 'agent-1' },
  });

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(3);
  });

  ctx.sweepClock.advance(60 * 60 * 1000);

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows.map((row) => ({ at: row.at, kind: row.kind }))).toStrictEqual([
      { at: Date.parse('2026-02-10T00:00:00.000Z'), kind: 'done' },
    ]);
  });
});

test('it reads the events a sweep keeps after a cursor from before the sweep', async () => {
  const ctx = await setupTest();

  await ctx.daemon.sendHookLines(
    { atcId: ctx.sessionID, event: 'SessionStart', payload: { session_id: 'agent-1' } },
    { atcId: ctx.sessionID, event: 'Stop', payload: { session_id: 'agent-1' } },
  );

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(2);
  });

  const before = await ctx.daemon.client.sendRequest('events.read', { limit: 1 });

  ctx.clock.advance(40 * 24 * 60 * 60 * 1000);

  await ctx.daemon.sendHookLines({
    atcId: ctx.sessionID,
    event: 'Stop',
    payload: { session_id: 'agent-1' },
  });

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(3);
  });

  ctx.sweepClock.advance(60 * 60 * 1000);

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(1);
  });

  const after = await ctx.daemon.client.sendRequest('events.read', { cursor: before['cursor'] });

  expect(after).toMatchObject({
    events: [{ kind: 'done', at: Date.parse('2026-02-10T00:00:00.000Z') }],
    more: false,
  });
});

test("it answers session.get with the session's last activity time after a sweep", async () => {
  const ctx = await setupTest();

  await ctx.daemon.sendHookLines(
    { atcId: ctx.sessionID, event: 'SessionStart', payload: { session_id: 'agent-1' } },
    { atcId: ctx.sessionID, event: 'Stop', payload: { session_id: 'agent-1' } },
  );

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(2);
  });

  ctx.clock.advance(24 * 60 * 60 * 1000);

  await ctx.daemon.sendHookLines({
    atcId: ctx.sessionID,
    event: 'PreToolUse',
    payload: { session_id: 'agent-1' },
  });

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(3);
  });

  ctx.clock.advance(40 * 24 * 60 * 60 * 1000);
  ctx.sweepClock.advance(60 * 60 * 1000);

  await waitFor(async () => {
    const rows = await ctx.store.readTrailRows();

    expect(rows).toHaveLength(1);
  });

  const got = await ctx.daemon.client.sendRequest('session.get', { session: ctx.sessionID });

  expect(got['lastActivityAt']).toBe(Date.parse('2026-01-02T00:00:00.000Z'));
});
