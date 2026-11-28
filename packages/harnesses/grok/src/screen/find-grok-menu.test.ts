import { expect, test } from 'bun:test';
import type { ScreenMenu } from '@atc/plugin-api';
import { findGrokMenu } from './find-grok-menu';

test.each<[string, readonly string[], ScreenMenu | null]>([
  [
    'a permission prompt with the cursor on its default option',
    [
      '  ┃',
      '  ┃  ›  Allow Edit to /home/dev/demo/notes.txt?',
      '  ┃',
      '  ┃  2 (○) Yes, allow edits in demo/ for this session',
      '  ┃  3 (●) Yes',
      '  ┃  4 (○) No, reject (type to add feedback)',
      "  ┃    (○) Yes, and don't ask again for anything (always-approve mode)",
      '  ┃',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    {
      text: 'Allow Edit to /home/dev/demo/notes.txt?',
      options: [
        { label: 'Yes, allow edits in demo/ for this session', checked: null },
        { label: 'Yes', checked: null },
        { label: 'No, reject (type to add feedback)', checked: null },
        { label: "Yes, and don't ask again for anything (always-approve mode)", checked: null },
      ],
      highlighted: 1,
    },
  ],
  [
    'a permission prompt with the cursor on its first option',
    [
      '  ┃',
      '  ┃  ›  Allow Edit to /home/dev/demo/notes.txt?',
      '  ┃',
      '  ┃  2 (●) Yes, allow edits in demo/ for this session',
      '  ┃  3 (○) Yes',
      '  ┃  4 (○) No, reject (type to add feedback)',
      "  ┃    (○) Yes, and don't ask again for anything (always-approve mode)",
      '  ┃',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    {
      text: 'Allow Edit to /home/dev/demo/notes.txt?',
      options: [
        { label: 'Yes, allow edits in demo/ for this session', checked: null },
        { label: 'Yes', checked: null },
        { label: 'No, reject (type to add feedback)', checked: null },
        { label: "Yes, and don't ask again for anything (always-approve mode)", checked: null },
      ],
      highlighted: 0,
    },
  ],
  [
    'a permission prompt with the cursor on its option with no number',
    [
      '  ┃',
      '  ┃  ›  Allow Edit to /home/dev/demo/notes.txt?',
      '  ┃',
      '  ┃  2 (○) Yes, allow edits in demo/ for this session',
      '  ┃  3 (○) Yes',
      '  ┃  4 (○) No, reject (type to add feedback)',
      "  ┃    (●) Yes, and don't ask again for anything (always-approve mode)",
      '  ┃',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    {
      text: 'Allow Edit to /home/dev/demo/notes.txt?',
      options: [
        { label: 'Yes, allow edits in demo/ for this session', checked: null },
        { label: 'Yes', checked: null },
        { label: 'No, reject (type to add feedback)', checked: null },
        { label: "Yes, and don't ask again for anything (always-approve mode)", checked: null },
      ],
      highlighted: 3,
    },
  ],
  [
    'the folder-trust dialog as options picked by their keys',
    [
      '                  Do you trust the contents of this directory?',
      '',
      '        Grok Build may run or modify contents in this directory,',
      '                         posing security risks.',
      '',
      '                       Yes, proceed                 y',
      '                       No, quit                     n',
    ],
    {
      text: 'Do you trust the contents of this directory?',
      options: [
        { label: 'Yes, proceed', checked: null, key: 'y' },
        { label: 'No, quit', checked: null, key: 'n' },
      ],
      highlighted: -1,
    },
  ],
  ['a screen with no menu', ['  ┃  fixing the build', '', '  Grok Build  1.0.92'], null],
])('it reads %s', (_name, lines, expected) => {
  expect(findGrokMenu(lines.join('\n'))).toStrictEqual(expected);
});
