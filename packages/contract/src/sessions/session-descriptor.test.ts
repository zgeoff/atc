import { expect, test } from 'bun:test';
import { SESSION_DESCRIPTOR_SCHEMA } from './session-descriptor';

function setupTest() {
  const descriptor = {
    id: 'a1b2c3d4-0000-4000-8000-000000000001',
    name: 'bakery',
    cwd: '/srv/work/bakery',
    state: 'working',
    lastMsg: 'working',
    agent: 'claude',
    pinned: false,
    lastAttachedAt: 1,
    repoRoot: '/srv/work/bakery',
    namedBy: 'user',
    createdAt: 1,
    mode: 'pty',
    alive: true,
    canEject: false,
    locator: { daemonID: 'a1b2c3d4-0000-4000-8000-000000000002', targetID: 'box' },
    lifecycle: { desired: 'run', vm: 'awake', harness: 'running', attachment: 'attached' },
  };

  return { descriptor };
}

test('it accepts a session with no host', () => {
  const ctx = setupTest();
  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse(ctx.descriptor);

  expect(result.data).not.toContainKey('host');
});

test('it accepts a host with a name, an id and an issuer', () => {
  const ctx = setupTest();

  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
    ...ctx.descriptor,
    host: { name: 'box-bakery', id: 'host-7', issuer: 'https://hosts.example.test' },
  });

  expect(result.data?.host).toStrictEqual({
    name: 'box-bakery',
    id: 'host-7',
    issuer: 'https://hosts.example.test',
  });
});

test('it accepts a host that has only a name', () => {
  const ctx = setupTest();

  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
    ...ctx.descriptor,
    host: { name: 'box-bakery' },
  });

  expect(result.data?.host).toStrictEqual({ name: 'box-bakery' });
});

test('it rejects a host with no name', () => {
  const ctx = setupTest();

  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
    ...ctx.descriptor,
    host: { id: 'host-7' },
  });

  expect(result.error?.issues).toPartiallyContain({ path: ['host', 'name'] });
});

test('it rejects a host id that is not text', () => {
  const ctx = setupTest();

  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
    ...ctx.descriptor,
    host: { name: 'box-bakery', id: 7 },
  });

  expect(result.error?.issues).toPartiallyContain({ path: ['host', 'id'] });
});

test.each([
  { state: 'blocked', kind: 'permission' },
  { state: 'blocked', kind: 'question' },
  { state: 'blocked', kind: 'auth' },
])('it accepts a $state session that waits on $kind', (row) => {
  const ctx = setupTest();
  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({ ...ctx.descriptor, ...row });

  expect(result.success).toBe(true);
});

test.each(['idle', 'working', 'done', 'error', 'exited'])(
  'it rejects a wait reason on a session in state %s',
  (state) => {
    const ctx = setupTest();

    const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
      ...ctx.descriptor,
      state,
      kind: 'permission',
    });

    expect(result.success).toBe(false);
  },
);

test('it rejects a wait reason the protocol does not name', () => {
  const ctx = setupTest();

  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
    ...ctx.descriptor,
    state: 'blocked',
    kind: 'idle',
  });

  expect(result.success).toBe(false);
});

test.each([
  { state: 'working', progress: 0, accepted: true },
  { state: 'working', progress: 100, accepted: true },
  { state: 'blocked', progress: 40, accepted: true },
  { state: 'working', progress: -1, accepted: false },
  { state: 'working', progress: 101, accepted: false },
  { state: 'working', progress: 12.5, accepted: false },
  { state: 'done', progress: 50, accepted: false },
  { state: 'idle', progress: 50, accepted: false },
])('it checks progress $progress in state $state', (row) => {
  const ctx = setupTest();

  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
    ...ctx.descriptor,
    state: row.state,
    progress: row.progress,
  });

  expect(result.success).toBe(row.accepted);
});

test.each([{ endConfirmed: false }, { endConfirmed: true }])(
  'it keeps endConfirmed $endConfirmed on an exited lifecycle',
  (row) => {
    const ctx = setupTest();

    const result = SESSION_DESCRIPTOR_SCHEMA.safeParse({
      ...ctx.descriptor,
      lifecycle: {
        ...ctx.descriptor.lifecycle,
        harness: 'exited',
        endConfirmed: row.endConfirmed,
      },
    });

    expect(result.data?.lifecycle).toStrictEqual({
      desired: 'run',
      vm: 'awake',
      harness: 'exited',
      attachment: 'attached',
      endConfirmed: row.endConfirmed,
    });
  },
);

test('it accepts a lifecycle with no endConfirmed', () => {
  const ctx = setupTest();
  const result = SESSION_DESCRIPTOR_SCHEMA.safeParse(ctx.descriptor);

  expect(result.data?.lifecycle).toStrictEqual({
    desired: 'run',
    vm: 'awake',
    harness: 'running',
    attachment: 'attached',
  });
});
