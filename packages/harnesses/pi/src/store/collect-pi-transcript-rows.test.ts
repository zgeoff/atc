import { expect, test } from 'bun:test';
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import { collectPiTranscriptRows } from './collect-pi-transcript-rows';

test.each([
  ['pi.reset', { role: 'user' as const, content: 'Carry on from the summary.', timestamp: 5 }],
  ['pi.compaction', { role: 'user' as const, content: 'The notes were written.', timestamp: 5 }],
  ['pi.system', { role: 'system' as const, content: 'Use the read tool.', timestamp: 5 }],
])('it gives no row for a %s entry', (kind, message) => {
  expect(collectPiTranscriptRows([{ kind, model: [message] }])).toStrictEqual([]);
});

test('it reads the text parts of a prompt and each image as an omitted part of its size', () => {
  const rows = collectPiTranscriptRows([
    {
      kind: 'pi.user',
      model: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Read the chart.' },
            { type: 'image', data: 'aGk=', mimeType: 'image/png' },
          ],
          timestamp: 7,
        },
      ],
    },
  ]);

  expect(rows).toStrictEqual([
    {
      thread: 'main',
      role: 'user',
      at: 7,
      blocks: [
        { type: 'text', text: 'Read the chart.' },
        { type: 'omitted', bytes: 2 },
      ],
      truncated: false,
    },
  ]);
});

test('it reads the text of a tool result and each image as an omitted part of its size', () => {
  const rows = collectPiTranscriptRows([
    {
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'call-1',
          toolName: 'read',
          content: [
            { type: 'text', text: 'Read image file [image/png].' },
            { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
          ],
          isError: false,
          timestamp: 9,
        },
      ],
    },
  ]);

  expect(rows).toStrictEqual([
    {
      thread: 'main',
      role: 'user',
      at: 9,
      blocks: [
        {
          type: 'tool_result',
          toolUseID: 'call-1',
          text: 'Read image file [image/png].',
          isError: false,
        },
        { type: 'omitted', bytes: 5 },
      ],
      truncated: false,
    },
  ]);
});

test('it reads the thinking, text and tool calls of an answer in order', () => {
  const answer = fauxAssistantMessage(
    [
      fauxThinking('The notes are short.'),
      fauxText('Counting.'),
      fauxToolCall('bash', { command: 'wc -l notes.txt' }, { id: 'call-1' }),
    ],
    { stopReason: 'toolUse' },
  );

  const rows = collectPiTranscriptRows([{ kind: 'pi.assistant', model: [answer] }]);

  expect(rows).toStrictEqual([
    {
      thread: 'main',
      role: 'assistant',
      at: answer.timestamp,
      blocks: [
        { type: 'thinking', text: 'The notes are short.' },
        { type: 'text', text: 'Counting.' },
        { type: 'tool_use', id: 'call-1', name: 'bash', input: '{"command":"wc -l notes.txt"}' },
      ],
      truncated: false,
    },
  ]);
});

test.each([
  ['aborted', true],
  ['error', false],
  ['stop', false],
] as const)('it marks an answer that stopped with %s as truncated: %p', (stopReason, truncated) => {
  const answer = fauxAssistantMessage('The notes hold', { stopReason });
  const rows = collectPiTranscriptRows([{ kind: 'pi.assistant', model: [answer] }]);

  expect(rows.map((row) => row.truncated)).toStrictEqual([truncated]);
});
