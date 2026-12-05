import { expect, test } from 'bun:test';
import { buildLogCursor } from './build-log-cursor';
import { parseLogCursor } from './parse-log-cursor';

function setupTest() {
  return {
    secret: new Uint8Array(32).fill(7),
    payload: {
      session: 's-1',
      caller: 'client:ledger',
      state: { kind: 'full' as const, offsets: { a1b2: 120 } },
    },
  };
}

test('it reads back the payload of a cursor it built', () => {
  const ctx = setupTest();

  expect(parseLogCursor(ctx.secret, buildLogCursor(ctx.secret, ctx.payload))).toStrictEqual(
    ctx.payload,
  );
});

test('it refuses a cursor that another secret signed', () => {
  const ctx = setupTest();
  const cursor = buildLogCursor(new Uint8Array(32).fill(9), ctx.payload);

  expect(parseLogCursor(ctx.secret, cursor)).toBeNull();
});

test('it refuses a cursor whose body changed', () => {
  const ctx = setupTest();
  const [, signature] = buildLogCursor(ctx.secret, ctx.payload).split('.');

  const forged = Buffer.from(JSON.stringify({ ...ctx.payload, session: 's-2' })).toString(
    'base64url',
  );

  expect(parseLogCursor(ctx.secret, `${forged}.${signature}`)).toBeNull();
});

test.each([
  ['an empty string', ''],
  ['text with no signature', 'abc'],
  ['a cursor with extra parts', 'a.b.c'],
])('it refuses %s', (_label, cursor) => {
  const ctx = setupTest();

  expect(parseLogCursor(ctx.secret, cursor)).toBeNull();
});

test('it holds no path in a cursor of an export', () => {
  const ctx = setupTest();

  const cursor = buildLogCursor(ctx.secret, {
    session: 's-1',
    caller: 'owner',
    state: { kind: 'export', snapshot: 'snap-1', offset: 700_000 },
  });

  expect(Buffer.from(cursor.split('.')[0] ?? '', 'base64url').toString()).not.toInclude('/');
});
