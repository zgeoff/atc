import { expect, test } from 'bun:test';
import { capFullRow } from './cap-full-row';

function setupTest() {
  return {
    row: (blocks: Parameters<typeof capFullRow>[0]['blocks']) => ({
      thread: 'main',
      role: 'user' as const,
      at: null,
      blocks,
      truncated: false,
    }),
  };
}

test('it returns a row that fits as it is', () => {
  const ctx = setupTest();
  const row = ctx.row([{ type: 'text', text: 'short' }]);

  expect(capFullRow(row, 1000)).toBe(row);
});

test('it cuts the long parts of a row to fit and marks the row truncated', () => {
  const ctx = setupTest();

  const row = ctx.row([
    { type: 'tool_result', toolUseID: 't1', text: 'x'.repeat(50_000), isError: false },
    { type: 'tool_use', id: 't2', name: 'Write', input: 'y'.repeat(50_000) },
  ]);

  const capped = capFullRow(row, 10_000);

  expect([capped.truncated, Buffer.byteLength(JSON.stringify(capped)) <= 10_000]).toStrictEqual([
    true,
    true,
  ]);
});

test('it keeps the kind and the ids of each part it cuts', () => {
  const ctx = setupTest();

  const row = ctx.row([
    { type: 'tool_result', toolUseID: 't1', text: 'x'.repeat(50_000), isError: true },
  ]);

  expect(capFullRow(row, 4000).blocks).toMatchObject([
    { type: 'tool_result', toolUseID: 't1', isError: true },
  ]);
});

test('it replaces a row that no cut fits with one omitted part', () => {
  const ctx = setupTest();

  const row = ctx.row(
    Array.from({ length: 200 }, (_, index) => ({
      type: 'text' as const,
      text: `${index}${'z'.repeat(5000)}`,
    })),
  );

  expect(capFullRow(row, 20_000).blocks).toMatchObject([{ type: 'omitted' }]);
});
