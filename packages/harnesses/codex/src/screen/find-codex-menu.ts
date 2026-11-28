import type { ScreenMenu, ScreenMenuOption } from '@atc/plugin-api';

const FOOTER = /^\s*Press enter to confirm or esc to \w/u;
const OPTION_START = /^(?<pointer>› |  )\d+\.\s+/u;
const CONTINUATION = /^ {4,}\S/u;

interface OptionRow {
  readonly text: string;
  readonly isUnderCursor: boolean;
}

export function findCodexMenu(screen: string): ScreenMenu | null {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const footer = lines.findLastIndex((line) => FOOTER.test(line));

  if (footer === -1) {
    return null;
  }

  const rows: OptionRow[] = [];
  let wrapped: string[] = [];
  let first = footer;

  for (let index = footer - 1; index >= 0; index--) {
    const line = lines[index] ?? '';
    const start = OPTION_START.exec(line);

    if (start !== null) {
      rows.unshift({
        text: [line.slice(start[0].length), ...wrapped].join(' '),
        isUnderCursor: start.groups?.['pointer'] === '› ',
      });

      wrapped = [];
      first = index;
    } else if (CONTINUATION.test(line)) {
      wrapped.unshift(line.trim());
    } else if (line !== '' || rows.length > 0) {
      break;
    }
  }

  const highlighted = rows.findIndex((row) => row.isUnderCursor);

  if (rows.length < 2 || highlighted === -1) {
    return null;
  }

  return {
    text: collectText(lines, first),
    options: rows.map((row) => parseOption(row.text)),
    highlighted,
  };
}

const MAX_TEXT_LINES = 24;

function collectText(lines: readonly string[], first: number): string {
  const block: string[] = [];

  for (let index = first - 1; index >= 0 && block.length < MAX_TEXT_LINES; index--) {
    const line = lines[index] ?? '';

    if (line.startsWith('•')) {
      break;
    }

    block.unshift(line.replace(/^ {1,2}/u, ''));
  }

  return block.join('\n').trim();
}

const OPTION_KEY = /^(?<label>.*?)(?:\s+\((?<key>[a-z]+)\))?$/u;

function parseOption(text: string): ScreenMenuOption {
  const groups = OPTION_KEY.exec(text)?.groups;
  const key = groups?.['key'];

  return { label: groups?.['label'] ?? text, checked: null, ...(key === undefined ? {} : { key }) };
}
