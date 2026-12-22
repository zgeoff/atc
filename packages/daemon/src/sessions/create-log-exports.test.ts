import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { toSessionID } from '@atcx/contract';
import { createTempDir } from '@zgeoff/testing/fs';
import { createLogExports } from './create-log-exports';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-log-exports-');
  const clock = buildStubClock(1000);

  const secret = new Uint8Array(32).fill(3);

  return {
    clock,
    session: toSessionID('s-1'),
    archive: (size: number) => new Uint8Array(size).fill(65),
    exports: createLogExports({
      directory: join(temporaryDirectory.path, 'exports'),
      clock,
      secret,
    }),
    smallExports: createLogExports({
      directory: join(temporaryDirectory.path, 'small'),
      clock,
      secret,
      maxStorageBytes: 100,
    }),
    foreignExports: createLogExports({
      directory: join(temporaryDirectory.path, 'foreign'),
      clock,
      secret: new Uint8Array(32).fill(9),
    }),
  };
}

test('it returns a whole small archive in one chunk with no cursor', async () => {
  const ctx = setupTest();

  const chunk = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(10)),
  });

  expect(chunk).toStrictEqual({
    data: Buffer.from(ctx.archive(10)).toString('base64'),
    offset: 0,
    size: 10,
    cursor: null,
  });
});

test('it cuts a large archive into chunks that join to the archive', async () => {
  const ctx = setupTest();

  const archive = new Uint8Array(700_000 * 2 + 5).map((_, index) => index % 251);

  const first = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(archive),
  });

  const second = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: first.cursor,
    readArchive: () => Promise.resolve(new Uint8Array()),
  });

  const third = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: second.cursor,
    readArchive: () => Promise.resolve(new Uint8Array()),
  });

  const chunks = [first, second, third];
  const joined = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.data, 'base64')));

  expect([joined.equals(archive), chunks.map((chunk) => chunk.offset), third.cursor]).toStrictEqual(
    [true, [0, 700_000, 700_000 * 2], null],
  );
});

test('it encodes a chunk under the protocol line of 1 MiB', async () => {
  const ctx = setupTest();

  const chunk = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 * 2)),
  });

  expect(Buffer.byteLength(JSON.stringify(chunk))).toBeLessThan(1_048_576);
});

test('it keeps serving the first archive after a later build', async () => {
  const ctx = setupTest();

  const first = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 + 1)),
  });

  const second = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: first.cursor,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  expect([second.offset, second.size]).toStrictEqual([700_000, 700_000 + 1]);
});

test('it refuses the cursor of an export to another caller', async () => {
  const ctx = setupTest();

  const first = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 + 1)),
  });

  const outcome = ctx.exports.readChunk({
    session: ctx.session,
    caller: 'client:other',
    cursor: first.cursor,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  await expect(outcome).rejects.toMatchObject({ code: 'bad_args' });
});

test('it refuses the cursor of an export to another session', async () => {
  const ctx = setupTest();

  const first = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 + 1)),
  });

  const outcome = ctx.exports.readChunk({
    session: toSessionID('s-2'),
    caller: 'owner',
    cursor: first.cursor,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  await expect(outcome).rejects.toMatchObject({ code: 'bad_args' });
});

test('it refuses a cursor that another daemon signed', async () => {
  const ctx = setupTest();

  const foreign = await ctx.foreignExports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 + 1)),
  });

  const outcome = ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: foreign.cursor,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  await expect(outcome).rejects.toMatchObject({ code: 'bad_args' });
});

test('it refuses a cursor after the archive went unread for its lifetime', async () => {
  const ctx = setupTest();

  const first = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 + 1)),
  });

  ctx.clock.advance(600_000);

  const outcome = ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: first.cursor,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  await expect(outcome).rejects.toMatchObject({ code: 'bad_args' });
});

test('it replaces the earlier export of the same caller and session', async () => {
  const ctx = setupTest();

  const first = await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 + 1)),
  });

  await ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(700_000 + 2)),
  });

  const outcome = ctx.exports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: first.cursor,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  await expect(outcome).rejects.toMatchObject({ code: 'bad_args' });
});

test('it refuses a third build at once from one caller', async () => {
  const ctx = setupTest();
  const release: (() => void)[] = [];

  const slow = (session: string) =>
    ctx.exports.readChunk({
      session: toSessionID(session),
      caller: 'owner',
      cursor: null,
      readArchive: () =>
        new Promise<Uint8Array>((resolve) => {
          release.push(() => {
            resolve(ctx.archive(1));
          });
        }),
    });

  const builds = [slow('s-a'), slow('s-b')];

  const third = ctx.exports.readChunk({
    session: toSessionID('s-c'),
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  await expect(third).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'export_busy' },
  });

  for (const finish of release) {
    finish();
  }

  await Promise.all(builds);
});

test('it refuses an archive that would pass the storage the exports may hold', async () => {
  const ctx = setupTest();

  await ctx.smallExports.readChunk({
    session: ctx.session,
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(1)),
  });

  const outcome = ctx.smallExports.readChunk({
    session: toSessionID('s-2'),
    caller: 'owner',
    cursor: null,
    readArchive: () => Promise.resolve(ctx.archive(100)),
  });

  await expect(outcome).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'export_storage_full' },
  });
});

test('it keeps within the storage cap when two builds of different sessions finish together', async () => {
  const ctx = setupTest();

  const outcomes = await Promise.allSettled(
    ['s-a', 's-b'].map((session) =>
      ctx.smallExports.readChunk({
        session: toSessionID(session),
        caller: 'owner',
        cursor: null,
        readArchive: () => Promise.resolve(ctx.archive(60)),
      }),
    ),
  );

  expect(outcomes.map((outcome) => outcome.status).toSorted()).toStrictEqual([
    'fulfilled',
    'rejected',
  ]);
});

test('it keeps one snapshot when two builds of one session finish together', async () => {
  const ctx = setupTest();

  const [first, second] = await Promise.all(
    [1, 2].map((size) =>
      ctx.exports.readChunk({
        session: ctx.session,
        caller: 'owner',
        cursor: null,
        readArchive: () => Promise.resolve(ctx.archive(700_000 + size)),
      }),
    ),
  );

  const outcomes = await Promise.allSettled(
    [first, second].map((chunk) =>
      ctx.exports.readChunk({
        session: ctx.session,
        caller: 'owner',
        cursor: chunk?.cursor ?? null,
        readArchive: () => Promise.resolve(ctx.archive(1)),
      }),
    ),
  );

  expect(outcomes.map((outcome) => outcome.status)).toStrictEqual(['rejected', 'fulfilled']);
});

test('it keeps the previous export when its replacement exceeds the quota', async () => {
  const ctx = setupTest();
  const directory = createTempDir('atc-export-replacement-');

  const exports = createLogExports({
    directory: join(directory.path, 'exports'),
    clock: ctx.clock,
    secret: new Uint8Array(32),
    maxStorageBytes: 700_001,
  });

  const request = { session: ctx.session, caller: 'owner', cursor: null };

  const first = await exports.readChunk({
    ...request,
    readArchive: () => Promise.resolve(ctx.archive(700_001)),
  });

  const replacement = exports.readChunk({
    ...request,
    readArchive: () => Promise.resolve(ctx.archive(700_002)),
  });

  await expect(replacement).rejects.toMatchObject({ data: { problem: 'export_storage_full' } });

  await Promise.allSettled([replacement]);

  const continuation = await exports.readChunk({
    ...request,
    cursor: first.cursor,
    readArchive: () => Promise.resolve(ctx.archive(700_001)),
  });

  expect(continuation).toStrictEqual({
    data: 'QQ==',
    offset: 700_000,
    size: 700_001,
    cursor: null,
  });
});

test('it replaces the previous export when the new one fits only without it', async () => {
  const ctx = setupTest();
  const directory = createTempDir('atc-export-swap-');

  const exports = createLogExports({
    directory: join(directory.path, 'exports'),
    clock: ctx.clock,
    secret: new Uint8Array(32),
    maxStorageBytes: 800_000,
  });

  const request = { session: ctx.session, caller: 'owner', cursor: null };

  await exports.readChunk({ ...request, readArchive: () => Promise.resolve(ctx.archive(700_001)) });

  const second = await exports.readChunk({
    ...request,
    readArchive: () => Promise.resolve(ctx.archive(700_002)),
  });

  expect(second.size).toBe(700_002);
});
