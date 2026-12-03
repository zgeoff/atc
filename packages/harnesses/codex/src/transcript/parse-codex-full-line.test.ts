import { expect, test } from 'bun:test';
import { parseCodexFullLine } from './parse-codex-full-line';

function setupTest() {
  return {
    itemLine: (payload: Record<string, unknown>) =>
      JSON.stringify({ timestamp: '2026-10-01T10:00:00.000Z', type: 'response_item', payload }),
  };
}

test('it reads a user message as one text block', () => {
  const ctx = setupTest();

  const line = ctx.itemLine({
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'list the open tasks' }],
  });

  expect(parseCodexFullLine(line, 'main')).toStrictEqual({
    thread: 'main',
    role: 'user',
    at: Date.parse('2026-10-01T10:00:00.000Z'),
    blocks: [{ type: 'text', text: 'list the open tasks' }],
    truncated: false,
  });
});

test('it reads a tool call with its whole input', () => {
  const ctx = setupTest();

  const line = ctx.itemLine({
    type: 'function_call',
    name: 'shell',
    call_id: 'call-1',
    arguments: '{"command":["ls","-la"]}',
  });

  expect(parseCodexFullLine(line, 'main')?.blocks).toStrictEqual([
    { type: 'tool_use', id: 'call-1', name: 'shell', input: '{"command":["ls","-la"]}' },
  ]);
});

test('it reads a tool output as a result of its call', () => {
  const ctx = setupTest();

  const line = ctx.itemLine({
    type: 'function_call_output',
    call_id: 'call-1',
    output: 'total 0',
  });

  expect(parseCodexFullLine(line, 'main')?.blocks).toStrictEqual([
    { type: 'tool_result', toolUseID: 'call-1', text: 'total 0', isError: false },
  ]);
});

test('it reads the summary of a reasoning item as thinking', () => {
  const ctx = setupTest();

  const line = ctx.itemLine({
    type: 'reasoning',
    summary: [{ type: 'summary_text', text: 'The listing is short.' }],
  });

  expect(parseCodexFullLine(line, 'main')?.blocks).toStrictEqual([
    { type: 'thinking', text: 'The listing is short.' },
  ]);
});

test.each([
  [
    'a developer message',
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'message', role: 'developer', content: [] },
    }),
  ],
  [
    'an event the response items repeat',
    JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed' } }),
  ],
  ['a line that is not JSON', 'not json'],
])('it reads %s as no row', (_label, line) => {
  expect(parseCodexFullLine(line, 'main')).toBeNull();
});
