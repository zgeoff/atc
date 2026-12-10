import { truncateSummary } from '@atc/core';
import { match } from 'ts-pattern';
import type { GrokStreamLine } from './parse-grok-stream-line';

export function renderGrokStreamLine(line: GrokStreamLine): string | null {
  return match(line)
    .with({ type: 'assistant' }, (assistant) => renderAssistantContent(assistant.message.content))
    .with({ type: 'result' }, (result) => {
      if ('errors' in result) {
        return `— headless turn stopped: ${result.subtype}`;
      }

      return result.is_error
        ? `— headless turn stopped: ${truncateSummary(result.result)}`
        : `— headless turn done: ${truncateSummary(result.result)}`;
    })
    .otherwise(() => null);
}

type AssistantLine = Extract<GrokStreamLine, { type: 'assistant' }>;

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
