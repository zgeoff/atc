import { cols } from './cols';
import { boxBottom, boxDivider, boxRow, boxTop, dimRow, drawBox } from './draw-box';
import { measureWidth } from './measure-width';
import { truncate } from './truncate';
import type { Row } from './types';

export function drawHelp(write: (chunk: string) => void) {
  const width = Math.min(cols() - 4, 60);

  const lines = [
    '⏎  attach the selected session',
    '⇥  attach the most urgent needs-you, else latest done',
    'f  jump: type a letter, then its label, to attach',
    'i  go home, and let the session behind the list go',
    'H  eject to a headless run (Claude only)',
    'P  revive a dead or headless session',
    'y  yank the resume command to the clipboard',
    'Y  yank the resume command, then kill here',
    'K  kill a live session and keep it; K again ends it',
    'X  end: stop the agent and remove the session',
    'p  pin or unpin — pinned sessions stay on top',
    "    a sub-session follows its parent's pin unless pinned",
    'g  group by repository, then by place, then flat',
    'n  new session',
    'r  adopt an external session',
    '/  filter · ↑↓/jk move · q quit',
  ];

  const rowsList: Row[] = [boxTop(width, 'keys')];

  for (const line of lines) {
    // One row per key keeps the box on a short screen; a narrow one cuts each line with `…`.
    const fitted = truncate(line, width - 4);

    rowsList.push(boxRow(width, fitted, measureWidth(fitted)));
  }

  rowsList.push(boxDivider(width), dimRow(width, 'esc/? back'), boxBottom(width));

  drawBox(rowsList, write);
}
