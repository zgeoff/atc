import { expect, test } from 'bun:test';
import { parseClaudeFullLine } from './parse-claude-full-line';

test('it reads a user prompt as one text block of the thread', () => {
  const line = JSON.stringify({
    type: 'user',
    message: { role: 'user', content: 'rename the widget' },
    timestamp: '2026-10-01T10:00:00.000Z',
  });

  expect(parseClaudeFullLine(line, 'main')).toStrictEqual({
    thread: 'main',
    role: 'user',
    at: Date.parse('2026-10-01T10:00:00.000Z'),
    blocks: [{ type: 'text', text: 'rename the widget' }],
    truncated: false,
  });
});

test('it keeps the thinking, the text and the whole input of each tool use', () => {
  const input = { file_path: '/src/widget.ts', old_string: 'a'.repeat(5000), new_string: 'b' };

  const line = JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'The widget is named twice.', signature: 'x' },
        { type: 'text', text: 'Editing it.' },
        { type: 'tool_use', id: 'tu-1', name: 'Edit', input },
      ],
    },
  });

  expect(parseClaudeFullLine(line, 'main')?.blocks).toStrictEqual([
    { type: 'thinking', text: 'The widget is named twice.' },
    { type: 'text', text: 'Editing it.' },
    { type: 'tool_use', id: 'tu-1', name: 'Edit', input: JSON.stringify(input) },
  ]);
});

test('it reads a tool result with its text and its error flag', () => {
  const line = JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'tu-1',
          content: 'exit 1: no such file',
          is_error: true,
        },
      ],
    },
  });

  expect(parseClaudeFullLine(line, 'main')?.blocks).toStrictEqual([
    { type: 'tool_result', toolUseID: 'tu-1', text: 'exit 1: no such file', isError: true },
  ]);
});

test('it joins the text parts of a tool result that holds a list', () => {
  const line = JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'tu-2',
          content: [
            { type: 'text', text: 'first' },
            { type: 'text', text: 'second' },
          ],
        },
      ],
    },
  });

  expect(parseClaudeFullLine(line, 'main')?.blocks).toStrictEqual([
    { type: 'tool_result', toolUseID: 'tu-2', text: 'first\nsecond', isError: false },
  ]);
});

test('it names the subagent thread it is given on each row', () => {
  const line = JSON.stringify({
    type: 'assistant',
    isSidechain: true,
    message: { role: 'assistant', content: [{ type: 'text', text: 'Found two callers.' }] },
  });

  expect(parseClaudeFullLine(line, 'agent-a1')?.thread).toBe('agent-a1');
});

test('it leaves a sidechain line out of the main thread', () => {
  const line = JSON.stringify({
    type: 'assistant',
    isSidechain: true,
    message: { role: 'assistant', content: [{ type: 'text', text: 'Found two callers.' }] },
  });

  expect(parseClaudeFullLine(line, 'main')).toBeNull();
});

test.each([
  ['a line that is not JSON', 'not json'],
  ['a line of another type', JSON.stringify({ type: 'attachment', attachment: {} })],
  [
    'a message with only an empty thinking block',
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] },
    }),
  ],
])('it reads %s as no row', (_label, line) => {
  expect(parseClaudeFullLine(line, 'main')).toBeNull();
});
