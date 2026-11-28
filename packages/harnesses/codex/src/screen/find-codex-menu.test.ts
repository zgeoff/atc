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
      '› 1. Yes, go ahead (y)',
      '  2. Yes, and remember this for commands that start with `touch /tmp/demo-outside.txt` (p)',
      '  3. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: [
        '• Running touch /tmp/demo-outside.txt',
        'Would you like to run the following command?',
        'Environment: local',
        'Reason: May I run the requested touch command outside the read-only sandbox?',
        '$ touch /tmp/demo-outside.txt',
      ].join('\n'),
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        {
          label:
            'Yes, and remember this for commands that start with `touch /tmp/demo-outside.txt`',
          printed: 2,
          checked: null,
          key: 'p',
        },
        {
          label: 'No, and give a different instruction',
          printed: 3,
          checked: null,
          key: 'esc',
        },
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
      '  1. Yes, go ahead (y)',
      '  2. Yes, and remember this for commands that start with `touch /tmp/demo-outside.txt` (p)',
      '› 3. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: [
        '• Running touch /tmp/demo-outside.txt',
        'Would you like to run the following command?',
        'Environment: local',
        'Reason: May I run the requested touch command outside the read-only sandbox?',
        '$ touch /tmp/demo-outside.txt',
      ].join('\n'),
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        {
          label:
            'Yes, and remember this for commands that start with `touch /tmp/demo-outside.txt`',
          printed: 2,
          checked: null,
          key: 'p',
        },
        {
          label: 'No, and give a different instruction',
          printed: 3,
          checked: null,
          key: 'esc',
        },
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
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: '• Running touch /tmp/demo-outside.txt\n\n\nWould you like to run the following command?\n\n$ touch /tmp/demo-outside.txt',
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        { label: 'No, and explain', printed: 2, checked: null, key: 'esc' },
      ],
      highlighted: 0,
    },
  ],
  [
    'a list of options with no key letters',
    [
      '  Would you like to grant these permissions?',
      '› 1. alder',
      '  2. birch',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: 'Would you like to grant these permissions?',
      options: [
        { label: 'alder', printed: 1, checked: null },
        { label: 'birch', printed: 2, checked: null },
      ],
      highlighted: 0,
    },
  ],
  [
    'an option that wraps onto a second row',
    [
      '• Running touch /tmp/demo-outside.txt',
      '  Would you like to run the following command?',
      '  $ touch /tmp/demo-outside.txt',
      '› 1. Yes, go ahead (y)',
      '  2. Yes, and remember this for every command that starts with',
      '     `touch /tmp/demo-outside.txt` in this folder (p)',
      '  3. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: '• Running touch /tmp/demo-outside.txt\nWould you like to run the following command?\n$ touch /tmp/demo-outside.txt',
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        {
          label:
            'Yes, and remember this for every command that starts with `touch /tmp/demo-outside.txt` in this folder',
          printed: 2,
          checked: null,
          key: 'p',
        },
        {
          label: 'No, and give a different instruction',
          printed: 3,
          checked: null,
          key: 'esc',
        },
      ],
      highlighted: 0,
    },
  ],
  [
    'a command that wraps onto a row with no indent',
    [
      '• Running grep -rn needle /tmp/demo-a /tmp/demo-b',
      '  Would you like to run the following command?',
      '  $ grep -rn needle /tmp/demo-a /tmp/demo-b /tmp/demo-c /tmp/demo-d',
      '/tmp/demo-e /tmp/demo-f',
      '› 1. Yes, go ahead (y)',
      '  2. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: [
        '• Running grep -rn needle /tmp/demo-a /tmp/demo-b',
        'Would you like to run the following command?',
        '$ grep -rn needle /tmp/demo-a /tmp/demo-b /tmp/demo-c /tmp/demo-d',
        '/tmp/demo-e /tmp/demo-f',
      ].join('\n'),
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        {
          label: 'No, and give a different instruction',
          printed: 2,
          checked: null,
          key: 'esc',
        },
      ],
      highlighted: 0,
    },
  ],
  [
    'a network-access approval',
    [
      '• Running curl https://demo.example.test',
      '  Do you want to approve network access to "demo.example.test"?',
      '› 1. Yes, just this once (y)',
      '  2. No, and tell Codex what to do differently (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: [
        '• Running curl https://demo.example.test',
        'Do you want to approve network access to "demo.example.test"?',
      ].join('\n'),
      options: [
        { label: 'Yes, just this once', printed: 1, checked: null, key: 'y' },
        {
          label: 'No, and tell Codex what to do differently',
          printed: 2,
          checked: null,
          key: 'esc',
        },
      ],
      highlighted: 0,
    },
  ],
  [
    'a wrapped command whose continuation rows start with the box prefix',
    [
      '• Running grep -rn needle /tmp/demo-a',
      '  │ /tmp/demo-b /tmp/demo-c',
      '  Would you like to run the following command?',
      '  $ grep -rn needle /tmp/demo-a /tmp/demo-b /tmp/demo-c',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: [
        '• Running grep -rn needle /tmp/demo-a',
        '  │ /tmp/demo-b /tmp/demo-c',
        'Would you like to run the following command?',
        '$ grep -rn needle /tmp/demo-a /tmp/demo-b /tmp/demo-c',
      ].join('\n'),
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        { label: 'No, and explain', printed: 2, checked: null, key: 'esc' },
      ],
      highlighted: 0,
    },
  ],
  [
    'a question about sending input to a numbered terminal, which is not one of the approval questions',
    [
      '• Waiting for terminal 17',
      '  Would you like to send input to terminal 17?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval quoted under a history entry whose verb is not one Codex prints',
    [
      '• Reproducing an example',
      '  Would you like to run the following command?',
      '  $ echo hello',
      '› 1. Yes, proceed (y)',
      '  2. No, explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval to make edits',
    [
      '• Edited notes.txt (+1 -0)',
      '  Would you like to make the following edits?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: '• Edited notes.txt (+1 -0)\nWould you like to make the following edits?',
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        { label: 'No, and explain', printed: 2, checked: null, key: 'esc' },
      ],
      highlighted: 0,
    },
  ],
  [
    'a prompt to send input to the existing terminal',
    [
      '• Waiting for the terminal',
      '  Would you like to send input to the existing terminal?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    {
      text: '• Waiting for the terminal\nWould you like to send input to the existing terminal?',
      options: [
        { label: 'Yes, go ahead', printed: 1, checked: null, key: 'y' },
        { label: 'No, and explain', printed: 2, checked: null, key: 'esc' },
      ],
      highlighted: 0,
    },
  ],
  [
    'an approval question quoted under a line of ordinary text',
    [
      '  Here is the approval example:',
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval question under ordinary text with a history entry far above it',
    [
      '• Running touch /tmp/demo-outside.txt',
      '  Here is the approval example:',
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval under a history entry that opens with prose',
    [
      '• Here is a quoted approval:',
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval quoted whole under a history heading that ends in a colon',
    [
      '• Printed an example:',
      '  Would you like to run the following command?',
      '  $ touch /tmp/demo-outside.txt',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval question that starts at the left edge',
    [
      '• Running touch /tmp/demo-outside.txt',
      'Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval whose footer starts at the left edge',
    [
      '• Running touch /tmp/demo-outside.txt',
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      'Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'a numbered list with a repeated option number under an approval question',
    [
      '• Running touch /tmp/demo-outside.txt',
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  1. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'a numbered list that skips an option number under an approval question',
    [
      '• Running touch /tmp/demo-outside.txt',
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  3. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'a quoted example approval that ordinary text follows',
    [
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
      '• Here is the example above.',
      '› write the next step',
    ],
    null,
  ],
  [
    'a numbered example list with a cursor mark and no confirm footer',
    ['  Steps:', '› 1. open the file', '  2. save it'],
    null,
  ],
  [
    'a numbered list under an ordinary question that ends with a read-more footer',
    [
      '  Would you like to see the steps?',
      '› 1. open the file',
      '  2. save it',
      '  Press enter to confirm or esc to read more',
    ],
    null,
  ],
  [
    'a numbered list under an ordinary question that ends with the real footer',
    [
      '  Would you like to see the steps?',
      '› 1. open the file',
      '  2. save it',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'an approval question that ends with a go-back footer',
    [
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to go back',
    ],
    null,
  ],
  [
    'an approval question with a footer that carries extra words',
    [
      '  Would you like to run the following command?',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel this step',
    ],
    null,
  ],
  [
    'an approval question that carries extra words after its question mark',
    [
      '  Would you like to run the following command? Say so.',
      '› 1. Yes, go ahead (y)',
      '  2. No, and explain (esc)',
      '  Press enter to confirm or esc to cancel',
    ],
    null,
  ],
  [
    'a numbered example with a cursor mark under a footer sentence in prose',
    [
      '  Steps:',
      '› 1. open the file',
      '  2. save it',
      '  Press enter to confirm or esc to read more',
    ],
    null,
  ],
  [
    'a screen of prose with a numbered list in it',
    ['Steps:', '  1. open the file', '  2. save it', '  Press enter to confirm or esc to cancel'],
    null,
  ],
  [
    'a lone option',
    ['  Pick one', '› 1. alder', '  Press enter to confirm or esc to cancel'],
    null,
  ],
])('it reads %s', (_name, lines, expected) => {
  expect(findCodexMenu(lines.join('\n'))).toStrictEqual(expected);
});

test('it gives two commands that differ only past a wrapped row different text', () => {
  const first = findCodexMenu(
    [
      '  Would you like to run the following command?',
      '  $ echo demo',
      '&& rm /tmp/demo-a',
      '› 1. Yes, go ahead (y)',
      '  2. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ].join('\n'),
  );

  const second = findCodexMenu(
    [
      '  Would you like to run the following command?',
      '  $ echo demo',
      '&& rm /tmp/demo-b',
      '› 1. Yes, go ahead (y)',
      '  2. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ].join('\n'),
  );

  expect(second?.text).not.toBe(first?.text);
});

test('it gives two commands that differ only above a long run of identical rows different text', () => {
  const [oak, ash] = ['oak', 'ash'].map((name) =>
    [
      '  Would you like to run the following command?',
      `  $ echo ${name}`,
      ...Array.from({ length: 30 }, () => '&& echo same'),
      '› 1. Yes, go ahead (y)',
      '  2. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ].join('\n'),
  );

  expect(findCodexMenu(oak ?? '')?.text).not.toBe(findCodexMenu(ash ?? '')?.text);
});

test('it gives two commands whose header is clipped to the same lines different text', () => {
  const [oak, ash] = ['oak', 'ash'].map((name) =>
    [
      `• Running rm -rf /tmp/demo-${name}`,
      '  Would you like to run the following command?',
      '  … +14 lines',
      '› 1. Yes, go ahead (y)',
      '  2. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ].join('\n'),
  );

  expect(findCodexMenu(oak ?? '')?.text).not.toBe(findCodexMenu(ash ?? '')?.text);
});

test('it gives two commands that differ only by a space before a quoted argument different text', () => {
  const [plain, spaced] = ["b'", " b'"].map((row) =>
    [
      '  Would you like to run the following command?',
      "  $ printf 'a",
      row,
      '› 1. Yes, go ahead (y)',
      '  2. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ].join('\n'),
  );

  expect(findCodexMenu(plain ?? '')?.text).not.toBe(findCodexMenu(spaced ?? '')?.text);
});

test('it gives two commands that differ only by a space before a line break different text', () => {
  const [plain, spaced] = ["'a", "'a "].map((row) =>
    [
      '  Would you like to run the following command?',
      `  $ printf ${row}`,
      "b'",
      '› 1. Yes, go ahead (y)',
      '  2. No, and give a different instruction (esc)',
      '  Press enter to confirm or esc to cancel',
    ].join('\n'),
  );

  expect(findCodexMenu(plain ?? '')?.text).not.toBe(findCodexMenu(spaced ?? '')?.text);
});
