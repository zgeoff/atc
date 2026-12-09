import { expect, test } from 'bun:test';
import { KEYS } from '@atc/core/test-utils/keys';
import { KEY, buildTextField, planTextEdit } from './key';
import type { TextEdit } from './key';

test.each<[string, string, number]>([
  ['ctrlC', KEYS.ctrlC, KEY.ctrlC],
  ['tab', KEYS.tab, KEY.tab],
  ['ctrlR', KEYS.ctrlR, KEY.ctrlR],
])('it reads the byte the test key %s types', (_name, key, byte) => {
  expect([...Buffer.from(key)]).toStrictEqual([byte]);
});

test.each<[string, string, TextEdit]>([
  ['esc', KEYS.esc, { kind: 'cancel' }],
  ['enter', KEYS.enter, { kind: 'submit', value: 'typed' }],
  ['backspace', KEYS.backspace, { kind: 'input', value: 'type', caret: 4 }],
  ['ctrlU', KEYS.ctrlU, { kind: 'input', value: '', caret: 0 }],
  ['up', KEYS.up, { kind: 'move', delta: -1 }],
  ['down', KEYS.down, { kind: 'move', delta: 1 }],
])('it reads the test key %s as the edit a text-entry screen takes', (_name, key, expected) => {
  expect(
    planTextEdit(
      Buffer.from(key),
      { value: 'typed', caret: 5 },
      { isLeaderKey: () => false, moves: true },
    ),
  ).toStrictEqual(expected);
});

test('it submits the whole pasted line when the paste ends in a newline', () => {
  const edit = planTextEdit(
    Buffer.from(`fleettest${KEYS.enter}`),
    { value: '', caret: 0 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'submit', value: 'fleettest' });
});

test('it submits the text already typed when enter arrives alone', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.enter),
    { value: 'fleettest', caret: 9 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'submit', value: 'fleettest' });
});

test('it appends a paste that carries no newline', () => {
  const edit = planTextEdit(
    Buffer.from('two words'),
    { value: 'one ', caret: 4 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'one two words', caret: 13 });
});

test('it cancels on a bare escape', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.esc),
    { value: 'typed', caret: 5 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'cancel' });
});

test('it reports the leader key ahead of any text it could be', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.ctrlSpace),
    { value: 'typed', caret: 5 },
    {
      isLeaderKey: (buf) => buf.toString() === KEYS.ctrlSpace,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'leader' });
});

test('it drops the last character on backspace', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.backspace),
    { value: 'typed', caret: 5 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'type', caret: 4 });
});

test('it clears the whole line on ctrl-u', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.ctrlU),
    { value: 'typed', caret: 5 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: '', caret: 0 });
});

test('it moves the selection down on an arrow when the screen has a list', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.down),
    { value: '', caret: 0 },
    {
      isLeaderKey: () => false,
      moves: true,
    },
  );

  expect(edit).toStrictEqual({ kind: 'move', delta: 1 });
});

test('it ignores an arrow on a screen without a list', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.up),
    { value: '', caret: 0 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'none' });
});

test('it ignores a chunk that carries no printable character', () => {
  const edit = planTextEdit(
    Buffer.from(`${KEYS.ctrlA}${KEYS.ctrlB}`),
    { value: 'typed', caret: 5 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'none' });
});

test('it deletes the word before the caret and the spaces after it on ctrl-w', () => {
  const edit = planTextEdit(
    Buffer.from(String.fromCodePoint(KEY.ctrlW)),
    { value: 'fix the picker  ', caret: 16 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'fix the ', caret: 8 });
});

test.each<[string, string]>([
  ['~/repos/pd4castr-api/', '~/repos/'],
  ['~/repos/', '~/'],
  ['~/', ''],
  ['cd ~/repos/atc', 'cd ~/repos/'],
])('it deletes back to the last slash of %p on ctrl-w', (value, expected) => {
  const edit = planTextEdit(
    Buffer.from(String.fromCodePoint(KEY.ctrlW)),
    { value, caret: value.length },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: expected, caret: expected.length });
});

test.each<[string, string, number, number]>([
  ['back', `${KEYS.esc}b`, 12, 8],
  ['back', `${KEYS.esc}b`, 8, 2],
  ['forward', `${KEYS.esc}f`, 0, 1],
  ['forward', `${KEYS.esc}f`, 1, 7],
])(
  'it moves the caret %s over one path part of ~/repos/atc/ from %p',
  (_direction, key, from, to) => {
    const edit = planTextEdit(
      Buffer.from(key),
      { value: '~/repos/atc/', caret: from },
      {
        isLeaderKey: () => false,
        moves: true,
      },
    );

    expect(edit).toStrictEqual({ kind: 'input', value: '~/repos/atc/', caret: to });
  },
);

test('it keeps the text after the caret on ctrl-w', () => {
  const edit = planTextEdit(
    Buffer.from(String.fromCodePoint(KEY.ctrlW)),
    { value: 'one two three', caret: 7 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'one  three', caret: 4 });
});

test.each<[string, string]>([
  ['alt', `${KEYS.esc}[1;3D`],
  ['meta', `${KEYS.esc}[1;9D`],
  ['readline', `${KEYS.esc}b`],
])(
  'it moves the caret to the start of the word before it on the %s option-left key',
  (_name, key) => {
    const edit = planTextEdit(
      Buffer.from(key),
      { value: 'one two three', caret: 9 },
      {
        isLeaderKey: () => false,
        moves: true,
      },
    );

    expect(edit).toStrictEqual({ kind: 'input', value: 'one two three', caret: 8 });
  },
);

test.each<[string, string]>([
  ['alt', `${KEYS.esc}[1;3C`],
  ['meta', `${KEYS.esc}[1;9C`],
  ['readline', `${KEYS.esc}f`],
])(
  'it moves the caret to the end of the word after it on the %s option-right key',
  (_name, key) => {
    const edit = planTextEdit(
      Buffer.from(key),
      { value: 'one two three', caret: 3 },
      {
        isLeaderKey: () => false,
        moves: true,
      },
    );

    expect(edit).toStrictEqual({ kind: 'input', value: 'one two three', caret: 7 });
  },
);

test('it moves the caret one character back on the left arrow', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.left),
    { value: 'typed', caret: 5 },
    {
      isLeaderKey: () => false,
      moves: true,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'typed', caret: 4 });
});

test('it moves the caret one character on along the right arrow', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.right),
    { value: 'typed', caret: 2 },
    {
      isLeaderKey: () => false,
      moves: true,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'typed', caret: 3 });
});

test('it reads no edit for the left arrow when the caret is already at the start', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.left),
    { value: 'typed', caret: 0 },
    {
      isLeaderKey: () => false,
      moves: true,
    },
  );

  expect(edit).toStrictEqual({ kind: 'none' });
});

test('it steps over a whole emoji on the left arrow', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.left),
    { value: 'go 🚀', caret: 5 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'go 🚀', caret: 3 });
});

test('it inserts typed text at the caret', () => {
  const edit = planTextEdit(
    Buffer.from('big '),
    { value: 'fix the bug', caret: 8 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'fix the big bug', caret: 12 });
});

test('it deletes the character before the caret on backspace', () => {
  const edit = planTextEdit(
    Buffer.from(KEYS.backspace),
    { value: 'typxed', caret: 4 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'typed', caret: 3 });
});

test('it applies a word move and the text typed after it when both arrive in one chunk', () => {
  const edit = planTextEdit(
    Buffer.from(`${KEYS.esc}bnew `),
    { value: 'one two', caret: 7 },
    {
      isLeaderKey: () => false,
      moves: false,
    },
  );

  expect(edit).toStrictEqual({ kind: 'input', value: 'one new two', caret: 8 });
});

test('#buildTextField puts the caret at the end of the text', () => {
  expect(buildTextField('typed')).toStrictEqual({ value: 'typed', caret: 5 });
});

test.each([
  ['the back-tab sequence', `${KEYS.esc}[Z`],
  ['the kitty form', `${KEYS.esc}[9;2u`],
  ['the modifyOtherKeys form', `${KEYS.esc}[27;2;9~`],
])('#planTextEdit ignores shift+tab as %s', (_name, sequence) => {
  const edit = planTextEdit(
    Buffer.from(sequence),
    { value: 'one', caret: 3 },
    { isLeaderKey: () => false, moves: true },
  );

  expect(edit).toStrictEqual({ kind: 'none' });
});
