import { expect, mock, test } from 'bun:test';
import { buildMockSessionDescriptor } from '@atc/protocol/test-utils/build-mock-session-descriptor';
import { toSessionID } from '@atcx/contract';
import { createFleetMirror } from '../fleet/create-fleet-mirror';
import type { DaemonName, SessionKey } from '../fleet/session-key';
import { buildMockMirrorSession } from '../test-utils/build-mock-mirror-session';
import { createFleetRestorer } from './create-fleet-restorer';

function setupTest() {
  const deps = {
    mirror: createFleetMirror(null),
    readSize: () => ({ cols: 80, rows: 24 }),
    sendRequest:
      mock<(daemon: DaemonName, method: string) => Promise<Readonly<Record<string, unknown>>>>(),
    attach: mock<(key: SessionKey) => Promise<void>>(() => Promise.resolve()),
    findFocusedKey: (): SessionKey | null => null,
    showHomeNotice: mock<(text: string) => void>(),
  };

  return deps;
}

test('it shows why the local daemon refused a restore and attaches nothing', async () => {
  const ctx = setupTest();

  ctx.sendRequest.mockRejectedValue(new Error('database or disk is full'));

  const restoreFleet = createFleetRestorer({ ...ctx, primaryName: null });

  await restoreFleet();

  expect(ctx.showHomeNotice).toHaveBeenCalledExactlyOnceWith('database or disk is full');
  expect(ctx.attach).not.toHaveBeenCalled();
});

test('it names the daemon that refused a restore when the daemon has a name', async () => {
  const ctx = setupTest();

  ctx.sendRequest.mockRejectedValue(new Error('database or disk is full'));

  const restoreFleet = createFleetRestorer({ ...ctx, primaryName: 'box' });

  await restoreFleet();

  expect(ctx.showHomeNotice).toHaveBeenCalledExactlyOnceWith('box: database or disk is full');
});

test('it attaches the restored session when the event that marks it live has not arrived yet', async () => {
  const ctx = setupTest();
  const mirror = createFleetMirror('box');

  mirror.upsert(buildMockMirrorSession({ daemon: 'box', id: 's-1', alive: false }));

  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-1'), alive: true });

  ctx.sendRequest.mockImplementation((daemon, method) => {
    const listed = daemon === 'box' ? { sessions: [descriptor] } : {};
    const answer = method === 'session.list' ? listed : { restored: 1 };

    return Promise.resolve(answer);
  });

  const restoreFleet = createFleetRestorer({ ...ctx, mirror, primaryName: 'box' });

  await restoreFleet();

  expect([
    ctx.sendRequest.mock.calls.map(([daemon, method]) => [daemon, method]),
    ctx.attach.mock.calls,
  ]).toStrictEqual([
    [
      ['box', 'fleet.restore'],
      ['box', 'session.list'],
      ['box', 'fleet.list'],
    ],
    [[{ daemon: 'box', id: 's-1' }]],
  ]);
});

test('it reads the session list only once the daemon answers the restore', async () => {
  const ctx = setupTest();

  ctx.mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-1', alive: false }));

  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-1'), alive: true });
  const restored = Promise.withResolvers<Readonly<Record<string, unknown>>>();

  ctx.sendRequest.mockImplementation((_daemon, method) => {
    const answer = method === 'session.list' ? { sessions: [descriptor] } : {};

    return method === 'fleet.restore' ? restored.promise : Promise.resolve(answer);
  });

  const restoreFleet = createFleetRestorer({ ...ctx, primaryName: null });
  const done = restoreFleet();
  const askedBeforeAnswer = ctx.sendRequest.mock.calls.map(([, method]) => method);

  restored.resolve({ restored: 1 });

  await done;

  expect([askedBeforeAnswer, ctx.attach.mock.calls]).toStrictEqual([
    ['fleet.restore'],
    [[{ daemon: null, id: 's-1' }]],
  ]);
});

test('it attaches a session the mirror already lists live when the list cannot be read', async () => {
  const ctx = setupTest();

  ctx.mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-1', alive: true }));

  ctx.sendRequest.mockImplementation((_daemon, method) =>
    method === 'session.list'
      ? Promise.reject(new Error('the daemon connection closed'))
      : Promise.resolve({ restored: 1 }),
  );

  const restoreFleet = createFleetRestorer({ ...ctx, primaryName: null });

  await restoreFleet();

  expect([ctx.attach.mock.calls, ctx.showHomeNotice.mock.calls]).toStrictEqual([
    [[{ daemon: null, id: 's-1' }]],
    [],
  ]);
});

test('it leaves a session the operator attached during the restore on screen', async () => {
  const ctx = setupTest();

  ctx.mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-1', alive: false }));

  const descriptor = buildMockSessionDescriptor({ id: toSessionID('s-1'), alive: true });
  let focused: SessionKey | null = null;

  ctx.sendRequest.mockImplementation((_daemon, method) => {
    const answer = method === 'session.list' ? { sessions: [descriptor] } : { restored: 1 };

    // The operator attaches another session while the list read is in flight.
    focused = method === 'session.list' ? { daemon: null, id: 's-2' } : focused;

    return Promise.resolve(answer);
  });

  const restoreFleet = createFleetRestorer({
    ...ctx,
    primaryName: null,
    findFocusedKey: () => focused,
  });

  await restoreFleet();

  expect(ctx.attach).not.toHaveBeenCalled();
});

test('it attaches nothing and shows no notice when the list cannot be read after a restore', async () => {
  const ctx = setupTest();

  ctx.mirror.upsert(buildMockMirrorSession({ daemon: null, id: 's-1', alive: false }));

  ctx.sendRequest.mockImplementation((_daemon, method) =>
    method === 'session.list'
      ? Promise.reject(new Error('the daemon connection closed'))
      : Promise.resolve({ restored: 1 }),
  );

  const restoreFleet = createFleetRestorer({ ...ctx, primaryName: null });

  await restoreFleet();

  expect([
    ctx.sendRequest.mock.calls.map(([, method]) => method),
    ctx.attach.mock.calls,
    ctx.showHomeNotice.mock.calls,
  ]).toStrictEqual([['fleet.restore', 'session.list'], [], []]);
});
