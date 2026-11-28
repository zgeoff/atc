import type { ScreenMenu, ScreenMenuOption } from '@atc/plugin-api';

const POINTER = '› ';
const OPTION = /^(?:› |  )\d+\.\s+(?<label>.*?)(?:\s+\((?<key>[a-z]+)\))?\s*$/u;

// Codex draws a menu's numbered options at the line start, with `›` on the one under the cursor
// and the key that picks each in parentheses at its end, and a footer line below them.
export function findCodexMenu(screen: string): ScreenMenu | null {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const at = lines.findLastIndex((line) => line.startsWith(POINTER) && OPTION.test(line));

  if (at === -1) {
    return null;
  }

  let first = at;

  while (first > 0 && OPTION.test(lines[first - 1] ?? '')) {
    first--;
  }

  let last = at;

  while (last < lines.length - 1 && OPTION.test(lines[last + 1] ?? '')) {
    last++;
  }

  const options = lines.slice(first, last + 1).map((line) => parseOption(line));

  if (options.length < 2) {
    return null;
  }

  return { text: collectText(lines, first), options, highlighted: at - first };
}

function parseOption(line: string): ScreenMenuOption {
  const groups = OPTION.exec(line)?.groups;
  const key = groups?.['key'];

  return { label: groups?.['label'] ?? '', checked: null, ...(key === undefined ? {} : { key }) };
}

const MAX_TEXT_LINES = 24;

// The menu's text is the indented block above its options; Codex starts the block's history
// entry, such as `• Running …`, at the line start.
function collectText(lines: readonly string[], first: number): string {
  const block: string[] = [];

  for (let index = first - 1; index >= 0 && block.length < MAX_TEXT_LINES; index--) {
    const line = lines[index] ?? '';

    if (line !== '' && !line.startsWith('  ')) {
      break;
    }

    block.unshift(line);
  }

  while (block[0] === '') {
    block.shift();
  }

  while (block.at(-1) === '') {
    block.pop();
  }

  const indent = Math.min(
    ...block.filter((line) => line !== '').map((line) => line.length - line.trimStart().length),
  );

  return block.map((line) => line.slice(indent)).join('\n');
}
