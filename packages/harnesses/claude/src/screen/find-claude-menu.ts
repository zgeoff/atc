import type { ScreenMenu, ScreenMenuOption, ScreenMenuScroll } from '@atc/plugin-api';

const POINTER = '❯ ';

// Claude Code shows at most five options of a list at a time, and fewer on a
// terminal too short for five below its dialog's eight rows of chrome, as
// many as fit at one, two or three rows per option.
const LIST_WINDOW = 5;
const DIALOG_CHROME_ROWS = 8;
const TALL_ROWS = DIALOG_CHROME_ROWS + LIST_WINDOW * 3;

// Claude Code indents every dialog's options and draws a prompt's `❯` at the line start,
// in the prompt box and in the conversation, so a `❯` at column 0 is no menu.
export function findClaudeMenu(screen: string, height = TALL_ROWS): ScreenMenu | null {
  const lines = screen.split('\n');
  const at = lines.findLastIndex((line) => hasPointer(line));

  if (at === -1 || !isPointerLine(lines[at] ?? '')) {
    return null;
  }

  const column = lines[at]?.indexOf(POINTER) ?? 0;

  if (column === 0) {
    return null;
  }

  let first = at;

  while (first > 0 && isOptionLine(lines[first - 1], column)) {
    first--;
  }

  let last = at;

  while (last < lines.length - 1 && isOptionLine(lines[last + 1], column)) {
    last++;
  }

  const rows = lines.slice(first, last + 1).map((line) => line.slice(column + POINTER.length));
  const parsed = parseOptions(rows, at - first);

  if (parsed === null || parsed.options.length < 2) {
    return null;
  }

  const scroll =
    findScroll(lines.slice(first, last + 1), column) ?? findHiddenScroll(parsed, height);

  return {
    text: collectText(lines, first),
    options: parsed.options,
    highlighted: parsed.highlighted,
    ...(scroll === null ? {} : { scroll }),
  };
}

function hasPointer(line: string): boolean {
  const at = line.indexOf(POINTER.trimEnd());

  return at !== -1 && line.slice(0, at).trim() === '';
}

function isPointerLine(line: string): boolean {
  const at = line.indexOf(POINTER);

  return (
    at !== -1 && line.slice(0, at).trim() === '' && line.slice(at + POINTER.length).trim() !== ''
  );
}

// The marks a list that shows only part of its options draws in the
// cursor's column, beside its first row and its last.
const MORE_ABOVE = '↑ ';
const MORE_BELOW = '↓ ';

function isOptionLine(line: string | undefined, column: number): boolean {
  if (line === undefined || line.slice(0, column).trim() !== '') {
    return false;
  }

  const mark = line.slice(column, column + POINTER.length);

  return (
    (mark.trim() === '' || mark === MORE_ABOVE || mark === MORE_BELOW) &&
    line.slice(column + POINTER.length).trim() !== ''
  );
}

interface ParsedOptions {
  readonly options: readonly ScreenMenuOption[];
  readonly highlighted: number;
}

const NUMBERED = /^(?<printed>\d+)\.\s+(?<label>.*)$/u;
const BOX = /^\[(?<box>.)\]\s+(?<label>.*)$/u;

function parseOptions(rows: readonly string[], pointerRow: number): ParsedOptions | null {
  const pointed = rows[pointerRow]?.trimStart() ?? '';

  if (NUMBERED.test(pointed)) {
    return parseNumberedOptions(rows, pointerRow);
  }

  const boxed = rows.some((row) => BOX.test(row.trimStart()));

  return {
    options: rows.map((row) => (boxed ? parseBoxOption(row) : parsePlainOption(row))),
    highlighted: pointerRow,
  };
}

function parseNumberedOptions(rows: readonly string[], pointerRow: number): ParsedOptions | null {
  const options: { label: string; printed: number; checked: null }[] = [];
  let highlighted = -1;

  for (const [index, row] of rows.entries()) {
    const numbered = NUMBERED.exec(row.trimStart());
    const last = options.at(-1);

    if (numbered !== null) {
      options.push({
        label: (numbered.groups?.['label'] ?? '').trim(),
        printed: Number(numbered.groups?.['printed']),
        checked: null,
      });
    } else if (last !== undefined) {
      last.label = `${last.label} ${row.trim()}`;
    }

    if (index === pointerRow) {
      highlighted = options.length - 1;
    }
  }

  if (highlighted === -1) {
    return null;
  }

  return { options, highlighted };
}

function parseBoxOption(row: string): ScreenMenuOption {
  const boxed = BOX.exec(row.trimStart());

  if (boxed === null) {
    return { label: row.trim(), checked: null };
  }

  return { label: (boxed.groups?.['label'] ?? '').trim(), checked: boxed.groups?.['box'] !== ' ' };
}

// Claude Code pickers put a check mark before the option already in effect.
const CURRENT_MARK = /^✔\s+/u;

function parsePlainOption(row: string): ScreenMenuOption {
  return { label: row.trim().replace(CURRENT_MARK, ''), checked: null };
}

function findScroll(rows: readonly string[], column: number): ScreenMenuScroll | null {
  const marks = new Set(rows.map((row) => row.slice(column, column + POINTER.length)));

  const above = marks.has(MORE_ABOVE);
  const below = marks.has(MORE_BELOW);

  return above || below ? { above, below } : null;
}

const ROWS_PER_OPTION = [1, 2, 3];

// Claude Code's cursor hides the scroll-below mark when it sits on the last row of a full
// window. A list that fills the window with the cursor on its last row may have more below.
function findHiddenScroll(parsed: ParsedOptions, height: number): ScreenMenuScroll | null {
  const boxed = parsed.options.findLastIndex((option) => option.checked !== null);
  const listed = boxed === -1 ? parsed.options.length : boxed + 1;

  const windows = ROWS_PER_OPTION.map((perOption) =>
    Math.min(LIST_WINDOW, Math.max(1, Math.floor((height - DIALOG_CHROME_ROWS) / perOption))),
  );

  return windows.includes(listed) && parsed.highlighted === listed - 1
    ? { above: false, below: false }
    : null;
}

const MAX_TEXT_LINES = 24;
const RULE = /^\s*[─━═╌]{8,}\s*$/u;

function collectText(lines: readonly string[], first: number): string {
  const above: string[] = [];

  for (let index = first - 1; index >= 0 && above.length < MAX_TEXT_LINES; index--) {
    const line = lines[index] ?? '';

    if (RULE.test(line)) {
      break;
    }

    above.unshift(line.trimEnd());
  }

  while (above[0] === '') {
    above.shift();
  }

  while (above.at(-1) === '') {
    above.pop();
  }

  const indent = Math.min(
    ...above.filter((line) => line !== '').map((line) => line.length - line.trimStart().length),
  );

  return above.map((line) => line.slice(indent)).join('\n');
}
