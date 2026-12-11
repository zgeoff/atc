import { expect, test } from 'bun:test';
import { parseNormalKeys } from './parse-normal-keys';
import type { ParsedKeys } from './parse-normal-keys';
import { splitGraphemes } from './split-graphemes';

test.each<[string, ParsedKeys]>([
  [
    'w',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'word-next', big: false }, count: 1 },
    },
  ],
  [
    '3w',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'word-next', big: false }, count: 3 },
    },
  ],
  [
    '12W',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'word-next', big: true }, count: 12 },
    },
  ],
  [
    'b',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'word-back', big: false }, count: 1 },
    },
  ],
  [
    'E',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'word-end', big: true }, count: 1 },
    },
  ],
  ['0', { kind: 'command', command: { kind: 'motion', motion: { kind: 'line-start' }, count: 1 } }],
  [
    '10l',
    { kind: 'command', command: { kind: 'motion', motion: { kind: 'char-right' }, count: 10 } },
  ],
  [
    '^',
    { kind: 'command', command: { kind: 'motion', motion: { kind: 'first-nonblank' }, count: 1 } },
  ],
  ['$', { kind: 'command', command: { kind: 'motion', motion: { kind: 'line-end' }, count: 1 } }],
  [
    ';',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'find-repeat', reverse: false }, count: 1 },
    },
  ],
  [
    ',',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'find-repeat', reverse: true }, count: 1 },
    },
  ],
  [
    '2fx',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'find', find: 'f', char: 'x' }, count: 2 },
    },
  ],
  [
    'T.',
    {
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'find', find: 'T', char: '.' }, count: 1 },
    },
  ],
  [
    'dw',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'motion', motion: { kind: 'word-next', big: false } },
        count: 1,
      },
    },
  ],
  [
    '2d3w',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'motion', motion: { kind: 'word-next', big: false } },
        count: 6,
      },
    },
  ],
  [
    'd0',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'motion', motion: { kind: 'line-start' } },
        count: 1,
      },
    },
  ],
  [
    'dd',
    {
      kind: 'command',
      command: { kind: 'operate', operator: 'd', target: { kind: 'line' }, count: 1 },
    },
  ],
  [
    '3cc',
    {
      kind: 'command',
      command: { kind: 'operate', operator: 'c', target: { kind: 'line' }, count: 3 },
    },
  ],
  [
    'yy',
    {
      kind: 'command',
      command: { kind: 'operate', operator: 'y', target: { kind: 'line' }, count: 1 },
    },
  ],
  [
    'ciw',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'c',
        target: { kind: 'object', textObject: { object: 'word', around: false } },
        count: 1,
      },
    },
  ],
  [
    'daW',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'object', textObject: { object: 'WORD', around: true } },
        count: 1,
      },
    },
  ],
  [
    'yi"',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'y',
        target: { kind: 'object', textObject: { object: '"', around: false } },
        count: 1,
      },
    },
  ],
  [
    "da'",
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'object', textObject: { object: "'", around: true } },
        count: 1,
      },
    },
  ],
  [
    'dtx',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'motion', motion: { kind: 'find', find: 't', char: 'x' } },
        count: 1,
      },
    },
  ],
  [
    '3x',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'motion', motion: { kind: 'char-right' } },
        count: 3,
      },
    },
  ],
  [
    'X',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'motion', motion: { kind: 'char-left' } },
        count: 1,
      },
    },
  ],
  [
    's',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'c',
        target: { kind: 'motion', motion: { kind: 'char-right' } },
        count: 1,
      },
    },
  ],
  [
    'S',
    {
      kind: 'command',
      command: { kind: 'operate', operator: 'c', target: { kind: 'line' }, count: 1 },
    },
  ],
  [
    'D',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'd',
        target: { kind: 'motion', motion: { kind: 'line-end' } },
        count: 1,
      },
    },
  ],
  [
    'C',
    {
      kind: 'command',
      command: {
        kind: 'operate',
        operator: 'c',
        target: { kind: 'motion', motion: { kind: 'line-end' } },
        count: 1,
      },
    },
  ],
  ['3rx', { kind: 'command', command: { kind: 'replace', char: 'x', count: 3 } }],
  ['~', { kind: 'command', command: { kind: 'toggle-case', count: 1 } }],
  ['2p', { kind: 'command', command: { kind: 'paste', before: false, count: 2 } }],
  ['P', { kind: 'command', command: { kind: 'paste', before: true, count: 1 } }],
  ['i', { kind: 'command', command: { kind: 'insert', at: 'caret', count: 1 } }],
  ['a', { kind: 'command', command: { kind: 'insert', at: 'after', count: 1 } }],
  ['I', { kind: 'command', command: { kind: 'insert', at: 'start', count: 1 } }],
  ['A', { kind: 'command', command: { kind: 'insert', at: 'end', count: 1 } }],
  ['3u', { kind: 'command', command: { kind: 'undo', count: 3 } }],
  ['.', { kind: 'command', command: { kind: 'repeat', count: null } }],
])('it reads the normal-mode keys %j as one command', (typed, expected) => {
  expect(
    parseNormalKeys(
      splitGraphemes(typed).map((part) => part.text),
      false,
    ),
  ).toStrictEqual(expected);
});

test.each<[string]>([
  ['d'],
  ['2'],
  ['2d'],
  ['d2'],
  ['f'],
  ['df'],
  ['r'],
  ['g'],
  ['di'],
  ['da'],
  ['y3'],
])('it waits for more keys after %j', (typed) => {
  expect(
    parseNormalKeys(
      splitGraphemes(typed).map((part) => part.text),
      true,
    ),
  ).toStrictEqual({ kind: 'more' });
});

test.each<[string]>([['dz'], ['dj'], ['dgg'], ['diz'], ['Z'], ['q'], ['2dz'], ['cx']])(
  'it rejects the keys %j',
  (typed) => {
    expect(
      parseNormalKeys(
        splitGraphemes(typed).map((part) => part.text),
        true,
      ),
    ).toStrictEqual({ kind: 'invalid' });
  },
);

test.each<[string, ParsedKeys]>([
  ['j', { kind: 'list-move', delta: 1 }],
  ['k', { kind: 'list-move', delta: -1 }],
  ['G', { kind: 'list-jump', to: 'last' }],
  ['gg', { kind: 'list-jump', to: 'first' }],
  ['/', { kind: 'command', command: { kind: 'clear-filter' } }],
])('it reads %j as a list key where the screen has a list', (typed, expected) => {
  expect(
    parseNormalKeys(
      splitGraphemes(typed).map((part) => part.text),
      true,
    ),
  ).toStrictEqual(expected);
});

test.each<[string]>([['j'], ['k'], ['G'], ['gg'], ['/']])(
  'it rejects the list key %j where the screen has no list',
  (typed) => {
    expect(
      parseNormalKeys(
        splitGraphemes(typed).map((part) => part.text),
        false,
      ),
    ).toStrictEqual({ kind: 'invalid' });
  },
);

test.each<[string]>([['2j'], ['3G'], ['2gg'], ['2/']])(
  'it rejects the list key %j after a count',
  (typed) => {
    expect(
      parseNormalKeys(
        splitGraphemes(typed).map((part) => part.text),
        true,
      ),
    ).toStrictEqual({ kind: 'invalid' });
  },
);

test('it caps a count at a thousand', () => {
  expect(
    parseNormalKeys(
      splitGraphemes('99999x').map((part) => part.text),
      false,
    ),
  ).toStrictEqual({
    kind: 'command',
    command: {
      kind: 'operate',
      operator: 'd',
      target: { kind: 'motion', motion: { kind: 'char-right' } },
      count: 1000,
    },
  });
});
