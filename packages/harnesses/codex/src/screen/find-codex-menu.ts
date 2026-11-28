import type { ScreenMenu, ScreenMenuOption } from '@atc/plugin-api';

const FOOTER = /^ {2}Press enter to confirm or esc to cancel$/u;
const OPTION_START = /^(?<pointer>› |  )(?<number>\d+)\.\s+/u;
const CONTINUATION = /^ {4,}\S/u;

interface OptionRow {
  readonly number: number;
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
        number: Number(start.groups?.['number']),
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

  // Codex numbers its options from 1 in order, so a list that does not is not its prompt.
  if (
    rows.length < 2 ||
    highlighted === -1 ||
    rows.some((row, index) => row.number !== index + 1)
  ) {
    return null;
  }

  const text = collectText(lines, first);

  if (text === null) {
    return null;
  }

  return { text, options: rows.map((row) => parseOption(row)), highlighted };
}

// The approval questions that Codex's own strings hold; ordinary output never draws them exactly.
const QUESTION = new RegExp(
  [
    String.raw`^ {2}Would you like to (?:run the following command|grant these permissions|make the following edits|send input to the existing terminal|send input to terminal \d+)\?$`,
    String.raw`^ {2}Do you want to approve network access to "[^"\s]+"\?$`,
  ].join('|'),
  'u',
);

// The rows Codex indents by two spaces. A row of a command keeps its own spaces, because a quoted
// argument that gains a leading space is a different command.
const INDENTED_HEADER = /^ {2}(?=Would you like|Do you want|Environment: |Reason: |\$ )/u;

function collectText(lines: readonly string[], first: number): string | null {
  const block: string[] = [];

  for (let index = first - 1; index >= 0; index--) {
    const line = lines[index] ?? '';

    if (line.startsWith('•')) {
      return null;
    }

    block.unshift(line.replace(INDENTED_HEADER, ''));

    if (QUESTION.test(line)) {
      const entry = collectHistoryEntry(lines, index);

      return entry === null ? null : [...entry, ...block].join('\n').trim();
    }
  }

  return null;
}

// Codex draws the approval under the history entry that names the command, which starts with `•`
// and a verb such as `Running`, or at the top of an empty screen, so any other row above the
// question, or an entry that opens with prose, means it is quoted.
const HISTORY_HEADER = /^• [A-Z][a-z]+(?:ing|ed)\b/u;

function collectHistoryEntry(lines: readonly string[], question: number): string[] | null {
  const entry: string[] = [];

  for (let index = question - 1; index >= 0; index--) {
    const line = lines[index] ?? '';

    entry.unshift(line);

    if (line.startsWith('•')) {
      return HISTORY_HEADER.test(line) ? entry : null;
    }

    if (line !== '') {
      return null;
    }
  }

  return [];
}

const OPTION_KEY = /^(?<label>.*?)(?:\s+\((?<key>[a-z]+)\))?$/u;

function parseOption(row: OptionRow): ScreenMenuOption {
  const groups = OPTION_KEY.exec(row.text)?.groups;
  const key = groups?.['key'];

  return {
    label: groups?.['label'] ?? row.text,
    number: row.number,
    checked: null,
    ...(key === undefined ? {} : { key }),
  };
}
