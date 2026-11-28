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
      '  ┃  2 (○) Yes, allow edits in demo/ until this run ends',
      '  ┃  3 (●) Yes, apply it',
      '  ┃  4 (○) No, decline and add a note',
      '  ┃    (○) Yes, and stop asking for every tool (blanket mode)',
      '  ┃',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    {
      text: 'Allow Edit to /home/dev/demo/notes.txt?',
      options: [
        { label: 'Yes, allow edits in demo/ until this run ends', checked: null },
        { label: 'Yes, apply it', checked: null },
        { label: 'No, decline and add a note', checked: null },
        { label: 'Yes, and stop asking for every tool (blanket mode)', checked: null },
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
      '  ┃  2 (●) Yes, allow edits in demo/ until this run ends',
      '  ┃  3 (○) Yes, apply it',
      '  ┃  4 (○) No, decline and add a note',
      '  ┃    (○) Yes, and stop asking for every tool (blanket mode)',
      '  ┃',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    {
      text: 'Allow Edit to /home/dev/demo/notes.txt?',
      options: [
        { label: 'Yes, allow edits in demo/ until this run ends', checked: null },
        { label: 'Yes, apply it', checked: null },
        { label: 'No, decline and add a note', checked: null },
        { label: 'Yes, and stop asking for every tool (blanket mode)', checked: null },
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
      '  ┃  2 (○) Yes, allow edits in demo/ until this run ends',
      '  ┃  3 (○) Yes, apply it',
      '  ┃  4 (○) No, decline and add a note',
      '  ┃    (●) Yes, and stop asking for every tool (blanket mode)',
      '  ┃',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    {
      text: 'Allow Edit to /home/dev/demo/notes.txt?',
      options: [
        { label: 'Yes, allow edits in demo/ until this run ends', checked: null },
        { label: 'Yes, apply it', checked: null },
        { label: 'No, decline and add a note', checked: null },
        { label: 'Yes, and stop asking for every tool (blanket mode)', checked: null },
      ],
      highlighted: 3,
    },
  ],
  [
    'a permission prompt whose option wraps onto a second row',
    [
      '  ┃',
      '  ┃  ›  Allow Edit to /home/dev/demo/notes.txt?',
      '  ┃',
      '  ┃  2 (○) Yes, allow edits in demo/ until this run ends and keep',
      '  ┃        the folder open',
      '  ┃  3 (●) Yes, apply it',
      '  ┃  4 (○) No, decline and add a note',
      '  ┃    (○) Yes, and stop asking for every tool (blanket mode)',
      '  ┃',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    {
      text: 'Allow Edit to /home/dev/demo/notes.txt?',
      options: [
        {
          label: 'Yes, allow edits in demo/ until this run ends and keep the folder open',
          checked: null,
        },
        { label: 'Yes, apply it', checked: null },
        { label: 'No, decline and add a note', checked: null },
        { label: 'Yes, and stop asking for every tool (blanket mode)', checked: null },
      ],
      highlighted: 1,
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
      '                       Yes, trust it                y',
      '                       No, leave                    n',
      '',
      '                                  Grok Build  1.0.92',
    ],
    {
      text: [
        'Do you trust the contents of this directory?',
        '',
        'Grok Build may run or modify contents in this directory,',
        'posing security risks.',
      ].join('\n'),
      options: [
        { label: 'Yes, trust it', checked: null, key: 'y' },
        { label: 'No, leave', checked: null, key: 'n' },
      ],
      highlighted: -1,
    },
  ],
  ['a screen with no menu', ['  ┃  fixing the build', '', '  Grok Build  1.0.92'], null],
  [
    'two aligned text rows that end in a letter, with no trust question',
    ['  Open the file            a', '  Close the file           b'],
    null,
  ],
  [
    'a boxed example whose last line only mentions the footer words',
    [
      '  ┃  ›  Allow Edit to /home/dev/demo/notes.txt?',
      '  ┃  2 (○) Yes, later',
      '  ┃  3 (●) Yes, now',
      '  The manual calls this Tab:next option',
    ],
    null,
  ],
  [
    'a prompt footer under boxed rows with no question line',
    [
      '  ┃  2 (○) Yes, later',
      '  ┃  3 (●) Yes, now',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    null,
  ],
  [
    'a quoted permission prompt followed by ordinary text',
    [
      '  ┃  ›  Allow Edit to /home/dev/demo/notes.txt?',
      '  ┃  2 (○) Yes, later',
      '  ┃  3 (●) Yes, now',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
      '  That is how the prompt looks.',
    ],
    null,
  ],
  [
    'a quoted trust dialog followed by ordinary text',
    [
      '  Do you trust the contents of this directory?',
      '',
      '  Yes, trust it                y',
      '  No, leave                    n',
      '  That is how the dialog looks.',
    ],
    null,
  ],
  [
    'a quoted trust dialog that ends the screen with no version line',
    [
      '  Do you trust the contents of this directory?',
      '',
      '  Yes, trust it                y',
      '  No, leave                    n',
    ],
    null,
  ],
  [
    'a quoted trust dialog followed by ordinary text and then the version line',
    [
      '  Do you trust the contents of this directory?',
      '',
      '  Yes, trust it                y',
      '  No, leave                    n',
      '  That is how the dialog looks.',
      '',
      '  Grok Build  1.0.92',
    ],
    null,
  ],
  [
    'a quoted permission prompt whose last option has no box row after it',
    [
      '  ┃  ›  Allow Edit to /home/dev/demo/notes.txt?',
      '  ┃',
      '  ┃  2 (○) Yes, later',
      '  ┃  3 (●) Yes, now',
      '',
      '  2/4:select  │  Tab:next option  │  Ctrl+c:cancel  │  Esc:scrollback',
    ],
    null,
  ],
  [
    'boxed marked rows with no prompt footer',
    ['  ┃  2 (○) Yes, later', '  ┃  3 (●) Yes, now'],
    null,
  ],
])('it reads %s', (_name, lines, expected) => {
  expect(findGrokMenu(lines.join('\n'))).toStrictEqual(expected);
});
