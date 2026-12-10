import { expect, test } from 'bun:test';
import { buildMockClaudeResultLine } from '../test-utils/build-mock-claude-result-line';
import { renderClaudeStreamLine } from './render-claude-stream-line';

test('it renders assistant text verbatim with pty line endings', () => {
  const rendered = renderClaudeStreamLine({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'first line\nsecond line' }] },
  });

  expect(rendered).toBe('first line\r\nsecond line');
});

test('it renders a tool call as a compact one-liner', () => {
  const rendered = renderClaudeStreamLine({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'bun test' } }] },
  });

  expect(rendered).toBe('⚙ Bash {"command":"bun test"}');
});

test('it renders a successful result as a closing line', () => {
  const rendered = renderClaudeStreamLine(
    buildMockClaudeResultLine({ result: 'done and verified' }),
  );

  expect(rendered).toBe('— headless turn done: done and verified');
});

test('it renders a failed result with its subtype', () => {
  const { result: _, ...totals } = buildMockClaudeResultLine();

  const rendered = renderClaudeStreamLine({
    ...totals,
    subtype: 'error_max_turns',
    is_error: true,
    errors: [],
  });

  expect(rendered).toBe('— headless turn stopped: error_max_turns');
});

test('it renders nothing for the init line', () => {
  expect(
    renderClaudeStreamLine({ type: 'system', subtype: 'init', session_id: 'agent-1' }),
  ).toBeNull();
});

test('it renders nothing for an assistant message without content', () => {
  expect(renderClaudeStreamLine({ type: 'assistant', message: { content: [] } })).toBeNull();
});

test('it renders nothing for a content block it does not know', () => {
  expect(
    renderClaudeStreamLine({ type: 'assistant', message: { content: [{ type: 'thinking' }] } }),
  ).toBeNull();
});

test('it truncates an oversized tool input summary', () => {
  const rendered = renderClaudeStreamLine({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Write', input: { data: 'x'.repeat(400) } }] },
  });

  expect(rendered).toBe(`⚙ Write {"data":"${'x'.repeat(190)}…`);
});
