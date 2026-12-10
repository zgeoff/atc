import { expect, test } from 'bun:test';
import { createFrameDecoder } from './create-frame-decoder';
import { MAX_FRAME_SLICE, encodeFrameParts } from './encode-frame-parts';

function setupTest() {
  const decoder = createFrameDecoder();

  return { readParts: (parts: readonly string[]) => parts.map((part) => decoder.readPart(part)) };
}

test('it encodes a small value as one part that ends its frame', () => {
  const parts = encodeFrameParts(7, { id: 7, ok: true, value: 'done' });

  expect(parts).toSatisfyAll((part: string) => part.startsWith('7 end '));
  expect(parts).toHaveLength(1);
});

test('it keeps undefined, bigint and byte arrays through a frame', () => {
  const ctx = setupTest();
  const value = { cursor: undefined, seq: 12n, bytes: new Uint8Array([1, 2, 3]) };

  expect(ctx.readParts(encodeFrameParts(1, value))).toStrictEqual([{ kind: 'frame', value }]);
});

test('it cuts a value larger than one slice into parts no longer than a slice', () => {
  const parts = encodeFrameParts(3, 'x'.repeat(MAX_FRAME_SLICE));

  expect({
    count: parts.length,
    longest: Math.max(...parts.map((part) => part.length - '3 more '.length)),
    flags: parts.map((part) => part.split(' ')[1]),
  }).toStrictEqual({ count: 2, longest: MAX_FRAME_SLICE, flags: ['more', 'end'] });
});

test('it joins the interleaved parts of two frames by their ids', () => {
  const ctx = setupTest();
  const first = encodeFrameParts(1, 'a'.repeat(MAX_FRAME_SLICE));
  const second = encodeFrameParts(2, 'b'.repeat(MAX_FRAME_SLICE));

  const readings = ctx.readParts([
    first[0] ?? '',
    second[0] ?? '',
    second[1] ?? '',
    first[1] ?? '',
  ]);

  expect(readings).toStrictEqual([
    { kind: 'partial' },
    { kind: 'partial' },
    { kind: 'frame', value: 'b'.repeat(MAX_FRAME_SLICE) },
    { kind: 'frame', value: 'a'.repeat(MAX_FRAME_SLICE) },
  ]);
});

test.each([
  ['a line that is not a frame part', 'hello'],
  ['a part whose slice is not a structured clone', '4 end aGVsbG8='],
])('it reads %s as malformed', (_label, line) => {
  const ctx = setupTest();

  expect(ctx.readParts([line])).toStrictEqual([{ kind: 'malformed' }]);
});
