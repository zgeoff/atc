import type { ScreenMenu, ScreenMenuOption } from '@atc/plugin-api';

export function findGrokMenu(screen: string): ScreenMenu | null {
  const lines = screen.split('\n').map((line) => line.trim());

  return findPermissionMenu(lines) ?? findKeyedMenu(lines);
}

const BAR = '┃';

const PERMISSION_FOOTER =
  /^(?<first>\d+)\/(?<last>\d+):select\s+│\s+Tab:next option\s+│\s+Ctrl\+c:cancel\s+│\s+Esc:scrollback$/u;

const BOXED_OPTION = /^┃\s+(?:(?<number>\d+)\s+)?\((?<mark>[○●])\)\s+(?<label>.*?)\s*$/u;

interface BoxedRow {
  readonly option: ScreenMenuOption;
  readonly isUnderCursor: boolean;
}

function findPermissionMenu(lines: readonly string[]): ScreenMenu | null {
  const footer = lines.findLastIndex((line) => PERMISSION_FOOTER.test(line));

  // The prompt owns the bottom of the screen, so text under a footer means the footer is quoted.
  if (footer === -1 || hasTextAfter(lines, footer)) {
    return null;
  }

  const rows: BoxedRow[] = [];
  let lastRow = -1;
  let wrapped: string[] = [];
  let first = footer;

  for (let index = footer - 1; index >= 0; index--) {
    const line = lines[index] ?? '';
    const option = BOXED_OPTION.exec(line);

    if (option !== null) {
      const printed = option.groups?.['number'];

      rows.unshift({
        option: {
          label: [option.groups?.['label'] ?? '', ...wrapped].join(' '),
          ...(printed === undefined ? {} : { printed: Number(printed) }),
          checked: null,
        },
        isUnderCursor: option.groups?.['mark'] === '●',
      });

      wrapped = [];
      first = index;
      lastRow = Math.max(lastRow, index);
    } else if (isWrappedRow(line)) {
      wrapped.unshift(line.slice(BAR.length).trim());

      lastRow = Math.max(lastRow, index);
    } else if ((line !== '' && line !== BAR) || rows.length > 0) {
      break;
    }
  }

  const highlighted = rows.findIndex((row) => row.isUnderCursor);

  // A live prompt's box ends with a bar row directly under its last option, and its footer names the
  // first and last number keys that pick an option, whichever option the cursor is on.
  if (
    rows.length < 2 ||
    highlighted === -1 ||
    rows.filter((row) => row.isUnderCursor).length !== 1 ||
    lines[lastRow + 1] !== BAR ||
    !isNumberedInOrder(rows) ||
    !isRangeOf(lines[footer] ?? '', rows)
  ) {
    return null;
  }

  const text = collectBoxText(lines, first);

  if (text === null) {
    return null;
  }

  return {
    text,
    options: rows.map((row) => row.option),
    highlighted,
  };
}

function hasTextAfter(lines: readonly string[], index: number): boolean {
  return lines.slice(index + 1).some((line) => line !== '');
}

const WRAPPED_INDENT = 8;

function isWrappedRow(line: string): boolean {
  const inner = line.slice(BAR.length);

  return (
    line.startsWith(BAR) &&
    inner.trim() !== '' &&
    inner.length - inner.trimStart().length >= WRAPPED_INDENT
  );
}

// Grok numbers the options it numbers one after another and leaves the last one bare.
function isNumberedInOrder(rows: readonly BoxedRow[]): boolean {
  const hasBareLast = rows.at(-1)?.option.printed === undefined;
  const end = hasBareLast ? -1 : rows.length;
  const numbered = rows.slice(0, end);
  const start = numbered[0]?.option.printed;

  return (
    start !== undefined && numbered.every((row, index) => row.option.printed === start + index)
  );
}

function isRangeOf(footer: string, rows: readonly BoxedRow[]): boolean {
  const groups = PERMISSION_FOOTER.exec(footer)?.groups;

  const numbers = rows.flatMap((row) =>
    row.option.printed === undefined ? [] : [row.option.printed],
  );

  return Number(groups?.['first']) === numbers[0] && Number(groups?.['last']) === numbers.at(-1);
}

const QUESTION = /^›\s+\S/u;

function collectBoxText(lines: readonly string[], first: number): string | null {
  const text: string[] = [];

  for (let index = first - 1; index >= 0; index--) {
    const line = lines[index] ?? '';

    if (!line.startsWith(BAR)) {
      return null;
    }

    const inner = line.slice(BAR.length).trim();

    text.unshift(inner.replace(/^›\s*/u, ''));

    if (QUESTION.test(inner)) {
      return text.join('\n').trim();
    }
  }

  return null;
}

const TRUST_QUESTION = /^Do you trust the contents of this directory\?$/u;

const TRUST_HEADER =
  /^(?:|[/~]\S.*|Grok Build may run or modify contents in this directory,|posing security risks\.)$/u;

const VERSION_LINE = /^Grok Build\s+\d\S*(?:\s+\[[a-z]+\])?$/u;
const KEYED_OPTION = /^(?<label>\S.*?\S)\s{3,}(?<key>[a-z])$/u;

// The dialog is the question, the folder path and a warning, the option rows one under another, and
// Grok's version line, with nothing else between or after them.
function findKeyedMenu(lines: readonly string[]): ScreenMenu | null {
  const question = lines.findLastIndex((line) => TRUST_QUESTION.test(line));

  // The dialog opens the screen, so any text above its question means the dialog is quoted.
  if (question === -1 || lines.slice(0, question).some((line) => line !== '')) {
    return null;
  }

  const header = lines.slice(question + 1, firstOptionAfter(lines, question));
  const options: ScreenMenuOption[] = [];

  for (const line of lines.slice(question + 1 + header.length)) {
    const groups = KEYED_OPTION.exec(line)?.groups;

    if (groups === undefined) {
      break;
    }

    options.push({
      label: groups['label'] ?? '',
      checked: null,
      key: groups['key'] ?? '',
    });
  }

  const trailing = lines
    .slice(question + 1 + header.length + options.length)
    .filter((line) => line !== '');

  if (
    options.length < 2 ||
    !header.every((line) => TRUST_HEADER.test(line)) ||
    trailing.length !== 1 ||
    !VERSION_LINE.test(trailing[0] ?? '')
  ) {
    return null;
  }

  // the warning between the question and the options is part of what the choice answers
  return {
    text: lines
      .slice(question, question + 1 + header.length)
      .join('\n')
      .trim(),
    options,
    highlighted: -1,
  };
}

function firstOptionAfter(lines: readonly string[], question: number): number {
  const index = lines.findIndex((line, row) => row > question && KEYED_OPTION.test(line));

  return index === -1 ? lines.length : index;
}
