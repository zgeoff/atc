import { expect, test } from 'bun:test';
import type { ScreenMenu } from '@atc/plugin-api';
import { findCodexMenu } from './find-codex-menu';

test.each<[string, readonly string[], ScreenMenu | null]>([
  [
    'the permission prompt with the cursor on its first option',
    [
      "  └ touch: cannot touch '/tmp/demo-outside.txt': Read-only file system",
      '• Running touch /tmp/demo-outside.txt',
      '  Would you like to run the following command?',
      '  Environment: local',
      '  Reason: May I run the requested touch command outside the read-only sandbox?',
      '  $ touch /tmp/demo-outside.txt',
      '› 1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with `touch /tmp/demo-outside.txt` (p)",
      '  3. No, and tell Codex what to do differently (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: [
        'Would you like to run the following command?',
        'Environment: local',
        'Reason: May I run the requested touch command outside the read-only sandbox?',
        '$ touch /tmp/demo-outside.txt',
      ].join('\n'),
      options: [
        { label: 'Yes, proceed', checked: null, key: 'y' },
        {
          label:
            "Yes, and don't ask again for commands that start with `touch /tmp/demo-outside.txt`",
          checked: null,
          key: 'p',
        },
        { label: 'No, and tell Codex what to do differently', checked: null, key: 'esc' },
      ],
      highlighted: 0,
    },
  ],
  [
    'the permission prompt with the cursor on its last option',
    [
      "  └ touch: cannot touch '/tmp/demo-outside.txt': Read-only file system",
      '• Running touch /tmp/demo-outside.txt',
      '  Would you like to run the following command?',
      '  Environment: local',
      '  Reason: May I run the requested touch command outside the read-only sandbox?',
      '  $ touch /tmp/demo-outside.txt',
      '  1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with `touch /tmp/demo-outside.txt` (p)",
      '› 3. No, and tell Codex what to do differently (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: [
        'Would you like to run the following command?',
        'Environment: local',
        'Reason: May I run the requested touch command outside the read-only sandbox?',
        '$ touch /tmp/demo-outside.txt',
      ].join('\n'),
      options: [
        { label: 'Yes, proceed', checked: null, key: 'y' },
        {
          label:
            "Yes, and don't ask again for commands that start with `touch /tmp/demo-outside.txt`",
          checked: null,
          key: 'p',
        },
        { label: 'No, and tell Codex what to do differently', checked: null, key: 'esc' },
      ],
      highlighted: 2,
    },
  ],
  [
    'the permission prompt a tall terminal draws with blank rows between its lines',
    [
      '• Running touch /tmp/demo-outside.txt',
      '',
      '',
      '  Would you like to run the following command?',
      '',
      '  $ touch /tmp/demo-outside.txt',
      '',
      '',
      '› 1. Yes, proceed (y)',
      '  2. No, and say why (esc)',
      '',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: 'Would you like to run the following command?\n\n$ touch /tmp/demo-outside.txt',
      options: [
        { label: 'Yes, proceed', checked: null, key: 'y' },
        { label: 'No, and say why', checked: null, key: 'esc' },
      ],
      highlighted: 0,
    },
  ],
  [
    'a list of options with no key letters',
    ['  Pick a model', '› 1. alder', '  2. birch'],
    {
      text: 'Pick a model',
      options: [
        { label: 'alder', checked: null },
        { label: 'birch', checked: null },
      ],
      highlighted: 0,
    },
  ],
  [
    'a screen of prose with a numbered list in it',
    ['Steps:', '  1. open the file', '  2. save it'],
    null,
  ],
  ['a lone option', ['  Pick one', '› 1. alder'], null],
])('it reads %s', (_name, lines, expected) => {
  expect(findCodexMenu(lines.join('\n'))).toStrictEqual(expected);
});
