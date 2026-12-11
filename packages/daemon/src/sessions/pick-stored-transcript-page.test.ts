import { expect, test } from 'bun:test';
import { pickStoredTranscriptPage } from './pick-stored-transcript-page';

test('it ends a page before the row that would pass its byte budget, and counts the rows it returned', () => {
  const rows = ['Write the notes.', 'n'.repeat(2000), 'Count the notes.'].map((text) => ({
    thread: 'main',
    role: 'user' as const,
    at: null,
    blocks: [{ type: 'text' as const, text }],
    truncated: false,
  }));

  const page = pickStoredTranscriptPage({ rows, start: 0, limit: 50, maxBytes: 1000 });

  expect(page).toStrictEqual({ rows: rows.slice(0, 1), next: 1, more: true });
});

test('it returns at least one row however large, cut to fit one protocol line', () => {
  const rows = [
    {
      thread: 'main',
      role: 'assistant' as const,
      at: null,
      blocks: [{ type: 'text' as const, text: 'n'.repeat(600_000) }],
      truncated: false,
    },
  ];

  const page = pickStoredTranscriptPage({ rows, start: 0, limit: 50, maxBytes: 1000 });

  expect({
    count: page.rows.length,
    truncated: page.rows[0]?.truncated,
    next: page.next,
    more: page.more,
  }).toStrictEqual({ count: 1, truncated: true, next: 1, more: false });
});
