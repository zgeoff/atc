import { truncateSummary } from '@atc/core';
import { match } from 'ts-pattern';
import type { ClaudeStreamLine } from './parse-claude-stream-line';

export function renderClaudeStreamLine(line: ClaudeStreamLine): string | null {
  return match(line)
    .with({ type: 'assistant' }, (assistant) => renderAssistantContent(assistant.message.content))
    .with({ type: 'result' }, (result) =>
      'errors' in result
        ? `— headless turn stopped: ${result.subtype}`
        : `— headless turn done: ${truncateSummary(result.result)}`,
    )
    .otherwise(() => null);
}

type AssistantLine = Extract<ClaudeStreamLine, { type: 'assistant' }>;

type ContentBlock = AssistantLine['message']['content'][number];

function renderAssistantContent(content: readonly ContentBlock[]): string | null {
  const lines = content.flatMap((block): string[] => {
    if ('text' in block) {
      return block.text.trim() === '' ? [] : [block.text.replaceAll('\n', '\r\n')];
    }

    if ('name' in block) {
      return [`⚙ ${block.name} ${truncateSummary(JSON.stringify(block.input ?? {}))}`];
    }

    return [];
  });

  return lines.length === 0 ? null : lines.join('\r\n');
}
