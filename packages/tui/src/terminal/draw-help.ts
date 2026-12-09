import { wrapText } from '../session-list/wrap-text';
import { cols } from './cols';
import { boxBottom, boxDivider, boxRow, boxTop, dimRow, drawBox } from './draw-box';
import { measureWidth } from './measure-width';
import type { Row } from './types';

export function drawHelp(write: (chunk: string) => void) {
  const width = Math.min(cols() - 4, 60);

  const lines = [
    '⏎  attach the selected session',
    '⇥  attach the most urgent needs-you, else latest done',
    'f  jump: type a letter of a name, then the label that shows, to attach it',
    'i  go home, and let the session behind the list go',
    'H  eject to a headless run (Claude only)',
    'P  revive a dead or headless session',
    'y  yank the resume command to the clipboard',
    'Y  yank the resume command, then kill here',
    'K  kill a live session and keep it; K again ends it',
    'X  end: stop the agent and remove the session',
    'p  pin or unpin — pinned sessions stay on top',
    '    a sub-session pins with its parent unless pinned itself',
    'g  group by repository, then by place, then flat',
    'n  new session',
    'r  adopt an external session',
    '/  filter · ↑↓/jk move · q quit',
  ];

  const rowsList: Row[] = [boxTop(width, 'keys')];

  for (const line of lines) {
    for (const wrapped of wrapKeyLine(line, width - 4)) {
      rowsList.push(boxRow(width, wrapped, measureWidth(wrapped)));
    }
  }

  rowsList.push(boxDivider(width), dimRow(width, 'esc/? back'), boxBottom(width));

  drawBox(rowsList, write);
}

// A key line wider than the box goes on in rows indented past its key, as the sub-session line is.
function wrapKeyLine(line: string, width: number): string[] {
  const indent = '    ';
  const head = line.startsWith(indent) ? indent : line.slice(0, 3);
  const [first = '', ...rest] = wrapText(line.slice(head.length), width - indent.length);

  return [`${head}${first}`, ...rest.map((part) => `${indent}${part}`)];
}
