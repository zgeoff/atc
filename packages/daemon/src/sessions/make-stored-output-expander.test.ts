import { expect, test } from 'bun:test';
import { makeStoredOutputExpander } from './make-stored-output-expander';

function setupTest() {
  const stored = 'line one\nline two';
  const thread = 'main';

  const readWindow = (name: string, offset: number, length: number) => {
    const bytes = Buffer.from(stored).subarray(offset, offset + length);
    const window = name === 'main/results/r-1.txt' ? { size: stored.length, bytes } : null;

    return Promise.resolve(window);
  };

  return {
    stored,
    row: (text: string) => ({
      thread,
      role: 'user' as const,
      at: null,
      blocks: [{ type: 'tool_result' as const, toolUseID: 't-1', text, isError: false }],
      truncated: false,
    }),
    expand: makeStoredOutputExpander({
      findStoredOutput: (text) => (text === 'preview' ? 'results/r-1.txt' : null),
      files: [
        { name: 'main.jsonl', size: 10, thread },
        { name: 'main/results/r-1.txt', size: Buffer.byteLength(stored), thread: null },
      ],
      readWindow,
    }),
    expandWithNoFile: makeStoredOutputExpander({
      findStoredOutput: () => 'results/other.txt',
      files: [],
      readWindow: () => Promise.resolve(null),
    }),
  };
}

test('it replaces the preview of a tool result with the stored result', async () => {
  const ctx = setupTest();

  const expanded = await ctx.expand(ctx.row('preview'));

  expect(expanded).toStrictEqual(ctx.row(ctx.stored));
});

test('it keeps the text of a tool result that names no stored result', async () => {
  const ctx = setupTest();

  const expanded = await ctx.expand(ctx.row('plain'));

  expect(expanded).toStrictEqual(ctx.row('plain'));
});

test('it keeps the preview when the session has no file of that name', async () => {
  const ctx = setupTest();

  const expanded = await ctx.expandWithNoFile(ctx.row('preview'));

  expect(expanded).toStrictEqual(ctx.row('preview'));
});
