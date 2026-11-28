import type { ScreenMenu, ScreenMenuOption } from '@atc/plugin-api';

export function findGrokMenu(screen: string): ScreenMenu | null {
  const lines = screen.split('\n').map((line) => line.trim());

  return findPermissionMenu(lines) ?? findKeyedMenu(lines);
}

// Grok draws a permission prompt in a box whose left edge is `┃`. Its options sit in the box
// after the question line, each as `(○)` or, under the cursor, `(●)`, and a number before the
// marker on all but the last.
const BOXED_OPTION = /^┃\s+(?:(?<number>\d+)\s+)?\((?<mark>[○●])\)\s+(?<label>.*?)\s*$/u;

function findPermissionMenu(lines: readonly string[]): ScreenMenu | null {
  const marked = lines.map((line) => BOXED_OPTION.exec(line)?.groups ?? null);
  const last = marked.findLastIndex((groups) => groups !== null);

  if (last === -1) {
    return null;
  }

  let first = last;

  while (first > 0 && marked[first - 1] !== null) {
    first--;
  }

  const rows = marked.slice(first, last + 1);
  const options = rows.map((groups) => ({ label: groups?.['label'] ?? '', checked: null }));
  const highlighted = rows.findIndex((groups) => groups?.['mark'] === '●');

  if (options.length < 2 || highlighted === -1) {
    return null;
  }

  return { text: collectBoxText(lines, first), options, highlighted };
}

const BAR = '┃';
const MAX_TEXT_LINES = 24;

function collectBoxText(lines: readonly string[], first: number): string {
  const text: string[] = [];

  for (let index = first - 1; index >= 0 && text.length < MAX_TEXT_LINES; index--) {
    const line = lines[index] ?? '';

    if (!line.startsWith(BAR)) {
      break;
    }

    text.unshift(line.slice(BAR.length).replace(/^\s*›?\s*/u, ''));
  }

  return text.join('\n').trim();
}

// The folder-trust dialog has no cursor: each option is a label with its key letter far to the
// right, in a column of its own.
const KEYED_OPTION = /^(?<label>\S.*?\S)\s{3,}(?<key>[a-z])$/u;

function findKeyedMenu(lines: readonly string[]): ScreenMenu | null {
  const keyed = lines.map((line) => KEYED_OPTION.exec(line)?.groups ?? null);
  const last = keyed.findLastIndex((groups) => groups !== null);

  if (last === -1) {
    return null;
  }

  let first = last;

  while (first > 0 && keyed[first - 1] !== null) {
    first--;
  }

  const options = keyed.slice(first, last + 1).map((groups): ScreenMenuOption => ({
    label: groups?.['label'] ?? '',
    checked: null,
    key: groups?.['key'] ?? '',
  }));

  if (options.length < 2) {
    return null;
  }

  return { text: getQuestion(lines, first), options, highlighted: -1 };
}

function getQuestion(lines: readonly string[], first: number): string {
  return (
    lines
      .slice(Math.max(0, first - MAX_TEXT_LINES), first)
      .findLast((line) => line.endsWith('?')) ?? ''
  );
}
