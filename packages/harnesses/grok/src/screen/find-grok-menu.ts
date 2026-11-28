import type { ScreenMenu, ScreenMenuOption } from '@atc/plugin-api';

export function findGrokMenu(screen: string): ScreenMenu | null {
  const lines = screen.split('\n').map((line) => line.trim());

  return findPermissionMenu(lines) ?? findKeyedMenu(lines);
}

const BAR = '┃';
const PERMISSION_FOOTER = /^\d+\/\d+:select\s+│\s+Tab:next option\s+│\s+Ctrl\+c:cancel/u;
const BOXED_OPTION = /^┃\s+(?:\d+\s+)?\((?<mark>[○●])\)\s+(?<label>.*?)\s*$/u;

interface BoxedRow {
  readonly label: string;
  readonly isUnderCursor: boolean;
}

function findPermissionMenu(lines: readonly string[]): ScreenMenu | null {
  const footer = lines.findLastIndex((line) => PERMISSION_FOOTER.test(line));

  // The prompt owns the bottom of the screen, so text under a footer means the footer is quoted.
  if (footer === -1 || hasTextAfter(lines, footer)) {
    return null;
  }

  const rows: BoxedRow[] = [];
  let wrapped: string[] = [];
  let first = footer;

  for (let index = footer - 1; index >= 0; index--) {
    const line = lines[index] ?? '';
    const option = BOXED_OPTION.exec(line);

    if (option !== null) {
      rows.unshift({
        label: [option.groups?.['label'] ?? '', ...wrapped].join(' '),
        isUnderCursor: option.groups?.['mark'] === '●',
      });

      wrapped = [];
      first = index;
    } else if (isWrappedRow(line)) {
      wrapped.unshift(line.slice(BAR.length).trim());
    } else if ((line !== '' && line !== BAR) || rows.length > 0) {
      break;
    }
  }

  const highlighted = rows.findIndex((row) => row.isUnderCursor);

  if (rows.length < 2 || highlighted === -1) {
    return null;
  }

  const text = collectBoxText(lines, first);

  if (text === null) {
    return null;
  }

  return {
    text,
    options: rows.map((row) => ({ label: row.label, checked: null })),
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
const KEYED_OPTION = /^(?<label>\S.*?\S)\s{3,}(?<key>[a-z])$/u;

function findKeyedMenu(lines: readonly string[]): ScreenMenu | null {
  const question = lines.findLastIndex((line) => TRUST_QUESTION.test(line));

  if (question === -1) {
    return null;
  }

  const options: ScreenMenuOption[] = [];
  let firstOption = -1;

  for (const [index, line] of lines.entries()) {
    const groups = index > question ? KEYED_OPTION.exec(line)?.groups : undefined;

    if (groups !== undefined) {
      firstOption = firstOption === -1 ? index : firstOption;

      options.push({ label: groups['label'] ?? '', checked: null, key: groups['key'] ?? '' });
    }
  }

  // The dialog owns the bottom of the screen, so text under its last option means it is quoted.
  if (
    options.length < 2 ||
    hasTextAfter(
      lines,
      lines.findLastIndex((line) => KEYED_OPTION.test(line)),
    )
  ) {
    return null;
  }

  // the warning between the question and the options is part of what the choice answers
  return { text: lines.slice(question, firstOption).join('\n').trim(), options, highlighted: -1 };
}
