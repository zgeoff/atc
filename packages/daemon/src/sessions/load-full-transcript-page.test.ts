import { expect, test } from 'bun:test';
import { buildTestLogSpec } from '../test-utils/build-test-log-spec';
import { buildLogCursor } from './build-log-cursor';
import { loadFullTranscriptPage, toLogKey } from './load-full-transcript-page';

function setupTest() {
  const spec = buildTestLogSpec('/unused');

  return {
    line: (text: string) => `${JSON.stringify({ text })}\n`,
    request: (
      files: Record<string, string>,
      limit: number,
      maxBytes: number,
      offsets: Record<string, number>,
    ) => ({
      logs: Object.entries(files).map(([name, content]) => ({
        name,
        size: Buffer.byteLength(content),
        thread: name,
      })),
      offsets,
      limit,
      maxBytes,
      parseLine: spec.parseFullLine,
      readWindow: (name: string, offset: number, length: number) => {
        const content = files[name];

        if (content === undefined) {
          return Promise.resolve(null);
        }

        const bytes = Buffer.from(content);

        return Promise.resolve({
          size: bytes.length,
          bytes: bytes.subarray(offset, offset + length),
        });
      },
    }),
  };
}

test('it returns every row of a short log and reports nothing more', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('one') + ctx.line('two') };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, {}));

  expect([page.rows.map((row) => row.blocks), page.more]).toStrictEqual([
    [[{ type: 'text', text: 'one' }], [{ type: 'text', text: 'two' }]],
    false,
  ]);
});

test('it stops at the limit and continues from its offsets', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('one') + ctx.line('two') + ctx.line('three') };

  const first = await loadFullTranscriptPage(ctx.request(files, 2, 262_144, {}));
  const second = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, first.offsets));

  expect([first.more, second.rows.map((row) => row.blocks), second.more]).toStrictEqual([
    true,
    [[{ type: 'text', text: 'three' }]],
    false,
  ]);
});

test('it stops before a row that would pass the byte budget', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('a'.repeat(400)) + ctx.line('b'.repeat(400)) };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 600, {}));

  expect([page.rows.length, page.more]).toStrictEqual([1, true]);
});

test('it returns a row larger than the budget when it is the first of the page', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('a'.repeat(4000)) };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 600, {}));

  expect(page.rows.length).toBe(1);
});

test('it leaves a line that the agent is still writing for the next page', async () => {
  const ctx = setupTest();
  const files = { main: `${ctx.line('one')}{"text":"par` };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, {}));

  expect([page.rows.length, page.offsets[toLogKey('main')]]).toStrictEqual([
    1,
    Buffer.byteLength(ctx.line('one')),
  ]);
});

test('it returns an omitted row for a line over the window', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('a'.repeat(1_100_000)) + ctx.line('after') };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, {}));

  expect(page.rows.map((row) => row.blocks[0]?.type)).toStrictEqual(['omitted', 'text']);
});

test('it reads each log from its own offset and names the thread of each row', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('m1'), sub: ctx.line('s1') };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, {}));

  expect(page.rows.map((row) => row.thread)).toStrictEqual(['main', 'sub']);
});

test('it keeps a key for each log in the offsets and no name', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('one') };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, {}));

  expect(Object.keys(page.offsets)).toStrictEqual([toLogKey('main')]);
});

test('it carries a page that ends before an oversized line to the start of that line', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('first') + ctx.line('a'.repeat(2_200_000)) + ctx.line('after') };

  const first = await loadFullTranscriptPage(ctx.request(files, 50, 100, {}));
  const second = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, first.offsets));

  expect([
    first.rows.map((row) => row.blocks[0]?.type),
    second.rows.map((row) => row.blocks[0]?.type),
  ]).toStrictEqual([['text'], ['omitted', 'text']]);
});

test('it reports nothing more when the log ends in a line the agent is still writing', async () => {
  const ctx = setupTest();
  const files = { main: `${ctx.line('one')}{"text":"par` };

  const page = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, {}));

  expect(page.more).toBe(false);
});

test('it returns a line that the agent finished after an earlier page left it', async () => {
  const ctx = setupTest();
  const partial = { main: `${ctx.line('one')}{"text":"par` };
  const finished = { main: `${ctx.line('one')}${ctx.line('partial')}` };

  const first = await loadFullTranscriptPage(ctx.request(partial, 50, 262_144, {}));
  const second = await loadFullTranscriptPage(ctx.request(finished, 50, 262_144, first.offsets));

  expect(second.rows.map((row) => row.blocks)).toStrictEqual([[{ type: 'text', text: 'partial' }]]);
});

test('it keeps the start of an unfinished line over the window until the line is finished', async () => {
  const ctx = setupTest();
  const body = 'a'.repeat(1_200_000);
  const partial = { main: `${ctx.line('one')}{"text":"${body}` };
  const finished = { main: `${ctx.line('one')}{"text":"${body}"}\n${ctx.line('after')}` };

  const first = await loadFullTranscriptPage(ctx.request(partial, 50, 262_144, {}));
  const second = await loadFullTranscriptPage(ctx.request(finished, 50, 262_144, first.offsets));

  expect([first.more, second.rows.map((row) => row.blocks[0]?.type)]).toStrictEqual([
    false,
    ['omitted', 'text'],
  ]);
});

test('it starts a log again from its beginning when the log has shrunk below the offset', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('one') };

  const page = await loadFullTranscriptPage(
    ctx.request(files, 50, 262_144, { [toLogKey('main')]: 5000 }),
  );

  expect(page.rows.map((row) => row.blocks)).toStrictEqual([[{ type: 'text', text: 'one' }]]);
});

test('it keeps the cursor of a session with a very large number of logs under the request line', async () => {
  const ctx = setupTest();

  const files = Object.fromEntries(
    Array.from({ length: 35_000 }, (_, index) => [`agent-${index}`, ctx.line('x')]),
  );

  const page = await loadFullTranscriptPage(ctx.request(files, 100_000, 100_000_000, {}));

  const cursor = buildLogCursor(new Uint8Array(32), {
    session: 's-1',
    caller: 'owner',
    state: { kind: 'full', offsets: page.offsets },
  });

  expect(Buffer.byteLength(cursor)).toBeLessThan(1_048_576 / 2);
});

test('it says how many bytes of logs it left out when a session has more logs than a cursor can track', async () => {
  const ctx = setupTest();

  const files = Object.fromEntries(
    Array.from({ length: 10_001 }, (_, index) => [`agent-${index}`, ctx.line('x')]),
  );

  const page = await loadFullTranscriptPage(ctx.request(files, 100_000, 100_000_000, {}));

  expect([page.rows[0]?.blocks, page.rows.length]).toStrictEqual([
    [{ type: 'omitted', bytes: Buffer.byteLength(ctx.line('x')) }],
    10_001,
  ]);
});

test('it says how many bytes of a compressed log it left out, once', async () => {
  const ctx = setupTest();
  const files = { 'rollout-1.jsonl.zst': 'zstd bytes' };

  const first = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, {}));
  const second = await loadFullTranscriptPage(ctx.request(files, 50, 262_144, first.offsets));

  expect([first.rows.map((row) => row.blocks), first.more, second.rows, second.more]).toStrictEqual(
    [[[{ type: 'omitted', bytes: 10 }]], false, [], false],
  );
});

test('it keeps no offset of a log the session no longer lists', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('one') };

  const page = await loadFullTranscriptPage(
    ctx.request(files, 50, 262_144, { [toLogKey('gone')]: 5 }),
  );

  expect(page.offsets).toStrictEqual({ [toLogKey('main')]: Buffer.byteLength(ctx.line('one')) });
});

test('it stops at the limit after the row that says how many bytes of logs it left out', async () => {
  const ctx = setupTest();

  const files = Object.fromEntries(
    Array.from({ length: 10_001 }, (_, index) => [`agent-${index}`, ctx.line('x')]),
  );

  const page = await loadFullTranscriptPage(ctx.request(files, 1, 100_000_000, {}));

  expect(page.rows.map((row) => row.blocks)).toStrictEqual([
    [{ type: 'omitted', bytes: Buffer.byteLength(ctx.line('x')) }],
  ]);
});

test('it starts a log again from its beginning when the log shrank after the listing', async () => {
  const ctx = setupTest();
  const files = { main: ctx.line('one') };
  const request = ctx.request(files, 50, 262_144, { [toLogKey('main')]: 30 });

  const page = await loadFullTranscriptPage({
    ...request,
    logs: [{ name: 'main', size: 40, thread: 'main' }],
  });

  expect(page.rows.map((row) => row.blocks)).toStrictEqual([[{ type: 'text', text: 'one' }]]);
});
