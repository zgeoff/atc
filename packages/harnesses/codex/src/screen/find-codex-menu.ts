import type { ScreenMenu, ScreenMenuOption } from '@atc/plugin-api';

const FOOTER = /^\s*Press enter to confirm or esc to cancel$/u;
const OPTION_START = /^(?<pointer>› |  )\d+\.\s+/u;
const CONTINUATION = /^ {4,}\S/u;

interface OptionRow {
  readonly text: string;
  readonly isUnderCursor: boolean;
}

export function findCodexMenu(screen: string): ScreenMenu | null {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const footer = lines.findLastIndex((line) => FOOTER.test(line));

  // The prompt owns the bottom of the screen, so text under a footer means the footer is quoted.
  if (footer === -1 || lines.slice(footer + 1).some((line) => line !== '')) {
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

  const text = collectText(lines, first);

  if (text === null) {
    return null;
  }

  return { text, options: rows.map((row) => parseOption(row.text)), highlighted };
}

// The approval questions that Codex's own strings hold; ordinary output never draws them exactly.
const QUESTION = new RegExp(
  [
    String.raw`^\s*Would you like to (?:run the following command|grant these permissions|make the following edits|send input to the existing terminal|send input to terminal \d+)\?$`,
    String.raw`^\s*Do you want to approve network access to "[^"\s]+"\?$`,
  ].join('|'),
  'u',
);

function collectText(lines: readonly string[], first: number): string | null {
  const block: string[] = [];

  for (let index = first - 1; index >= 0; index--) {
    const line = lines[index] ?? '';

    if (line.startsWith('•')) {
      return null;
    }

    block.unshift(line.replace(/^ {1,2}/u, ''));

    if (QUESTION.test(line)) {
      return [...collectHistoryEntry(lines, index), ...block].join('\n').trim();
    }
  }

  return null;
}

// A long command is clipped out of the approval header, so the history entry above it, which starts
// with `•` and names the command, is the one text that tells two such prompts apart.
function collectHistoryEntry(lines: readonly string[], question: number): string[] {
  const entry: string[] = [];

  for (let index = question - 1; index >= 0; index--) {
    const line = lines[index] ?? '';

    entry.unshift(line.replace(/^ {1,2}/u, ''));

    if (line.startsWith('•')) {
      return entry;
    }
  }

  return [];
}

const OPTION_KEY = /^(?<label>.*?)(?:\s+\((?<key>[a-z]+)\))?$/u;

function parseOption(text: string): ScreenMenuOption {
  const groups = OPTION_KEY.exec(text)?.groups;
  const key = groups?.['key'];

  return { label: groups?.['label'] ?? text, checked: null, ...(key === undefined ? {} : { key }) };
}
