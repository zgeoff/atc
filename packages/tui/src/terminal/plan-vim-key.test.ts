import { expect, test } from 'bun:test';
import { KEYS } from '@atc/core/test-utils/keys';
import { buildTextField, planTextEdit, toTextField } from './key';
import type { TextEdit } from './key';

function setupTest() {
  const tokens: Readonly<Record<string, string>> = {
    '<esc>': KEYS.esc,
    '<enter>': KEYS.enter,
    '<bs>': KEYS.backspace,
    '<c-r>': KEYS.ctrlR,
    '<c-d>': KEYS.ctrlD,
    '<c-u>': KEYS.ctrlU,
    '<c-w>': KEYS.ctrlW,
    '<left>': KEYS.left,
    '<right>': KEYS.right,
    '<up>': KEYS.up,
    '<down>': KEYS.down,
    '<a-left>': '\u001B[1;3D',
    '<a-right>': '\u001B[1;3C',
  };

  // Presses each key of `script`, such as `<esc>0cwhi<esc>`, on a field that holds `value` with
  // the caret at its end, and reports the field and the last edit.
  const run = (value: string, script: string, moves = false) => {
    let field = buildTextField(value);
    let last: TextEdit = { kind: 'none' };
    let rest = script;

    while (rest !== '') {
      const token = /^<[a-z-]+>/u.exec(rest)?.[0] ?? '';

      const length =
        token === '' ? String.fromCodePoint(rest.codePointAt(0) ?? 0).length : token.length;

      last = planTextEdit(Buffer.from(tokens[token] ?? rest.slice(0, length)), field, {
        isLeaderKey: (buf) => buf.toString() === KEYS.ctrlSpace,
        keymap: 'vim',
        moves,
        width: 80,
      });

      if (last.kind === 'input') {
        field = toTextField(last);
      }

      rest = rest.slice(length);
    }

    return { field, last, mode: field.vim?.mode ?? 'insert' };
  };

  return { run };
}

test.each<[string, string, string, number]>([
  ['<esc>0w', 'foo bar baz', 'foo bar baz', 4],
  ['<esc>03w', 'foo bar baz', 'foo bar baz', 10],
  ['<esc>0e', 'foo bar baz', 'foo bar baz', 2],
  ['<esc>0ee', 'foo bar baz', 'foo bar baz', 6],
  ['<esc>b', 'foo bar baz', 'foo bar baz', 8],
  ['<esc>2b', 'foo bar baz', 'foo bar baz', 4],
  ['<esc>0l', 'foo bar baz', 'foo bar baz', 1],
  ['<esc>0$', 'foo bar baz', 'foo bar baz', 10],
  ['<esc>$0', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>$^', '  foo', '  foo', 2],
  ['<esc>0w', 'a.b c', 'a.b c', 1],
  ['<esc>0W', 'a.b c', 'a.b c', 4],
  ['<esc>0e', 'a.b c', 'a.b c', 1],
  ['<esc>0E', 'a.b c', 'a.b c', 2],
  ['<esc>0ee', 'a.b c', 'a.b c', 2],
  ['<esc>$B', 'a.b c', 'a.b c', 0],
  ['<esc>$b', 'a.b c', 'a.b c', 2],
  ['<esc>0w', 'a_1 b', 'a_1 b', 4],
  ['<esc>0fb', 'foo bar baz', 'foo bar baz', 4],
  ['<esc>0tb', 'foo bar baz', 'foo bar baz', 3],
  ['<esc>0fz', 'foo bar baz', 'foo bar baz', 10],
  ['<esc>02fo', 'foo bar baz', 'foo bar baz', 2],
  ['<esc>$Fo', 'foo bar baz', 'foo bar baz', 2],
  ['<esc>$To', 'foo bar baz', 'foo bar baz', 3],
  ['<esc>0f?', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0fb;', 'foo bar baz', 'foo bar baz', 8],
  ['<esc>0fb;,', 'foo bar baz', 'foo bar baz', 4],
  ['<esc>0tb;', 'foo bar baz', 'foo bar baz', 7],
  ['<esc>0<right>', 'foo bar baz', 'foo bar baz', 1],
  ['<esc><left>', 'foo bar baz', 'foo bar baz', 9],
  ['<esc>0h', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>l', 'foo bar baz', 'foo bar baz', 10],
  ['<esc>', '😀', '😀', 0],
  ['<esc>0l', '😀b', '😀b', 2],
  ['<esc>$h', '😀b', '😀b', 0],
  ['<esc>0w', '😀 b', '😀 b', 3],
])('it moves the caret of a normal-mode field with %j on %j', (script, value, expected, caret) => {
  const ctx = setupTest();
  const field = ctx.run(value, script).field;

  expect({ value: field.value, caret: field.caret }).toStrictEqual({ value: expected, caret });
});

test.each<[string, string, string, number]>([
  ['<esc>0dw', 'foo bar baz', 'bar baz', 0],
  ['<esc>02dw', 'foo bar baz', 'baz', 0],
  ['<esc>0d2w', 'foo bar baz', 'baz', 0],
  ['<esc>02d2w', 'foo bar baz', '', 0],
  ['<esc>0wdw', 'foo bar baz', 'foo baz', 4],
  ['<esc>$dw', 'foo bar baz', 'foo bar ba', 9],
  ['<esc>0dd', 'foo bar baz', '', 0],
  ['<esc>0wd$', 'foo bar baz', 'foo ', 3],
  ['<esc>0wD', 'foo bar baz', 'foo ', 3],
  ['<esc>db', 'foo bar baz', 'foo bar z', 8],
  ['<esc>0de', 'foo bar baz', ' bar baz', 0],
  ['<esc>0dE', 'a.b c', ' c', 0],
  ['<esc>0dW', 'a.b c', 'c', 0],
  ['<esc>0dfb', 'foo bar baz', 'ar baz', 0],
  ['<esc>0dtb', 'foo bar baz', 'bar baz', 0],
  ['<esc>$dFo', 'foo bar baz', 'foz', 2],
  ['<esc>$dTo', 'foo bar baz', 'fooz', 3],
  ['<esc>0wd0', 'foo bar baz', 'bar baz', 0],
  ['<esc>0wd^', 'foo bar baz', 'bar baz', 0],
  ['<esc>0dfz', 'foo bar baz', '', 0],
  ['<esc>0dfq', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0dl', 'foo bar baz', 'oo bar baz', 0],
  ['<esc>0d3l', 'foo bar baz', ' bar baz', 0],
  ['<esc>$dl', 'foo bar baz', 'foo bar ba', 9],
  ['<esc>$dh', 'foo bar baz', 'foo bar bz', 9],
  ['<esc>0dh', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0d<right>', 'foo bar baz', 'oo bar baz', 0],
  ['<esc>0dfb;', 'foo bar baz', 'ar baz', 3],
  ['<esc>0fbdt;', 'foo bar baz', 'foo bar baz', 4],
  ['<esc>0wdiw', 'foo bar baz', 'foo  baz', 4],
  ['<esc>0wdaw', 'foo bar baz', 'foo baz', 4],
  ['<esc>daw', 'foo bar baz', 'foo bar', 6],
  ['<esc>0diw', 'foo bar baz', ' bar baz', 0],
  ['<esc>0daw', 'foo bar baz', 'bar baz', 0],
  ['<esc>diw', 'foo bar baz', 'foo bar ', 7],
  ['<esc>0lllldiw', 'foo bar baz', 'foo  baz', 4],
  ['<esc>0lllldaw', 'foo bar baz', 'foo baz', 4],
  ['<esc>0d2iw', 'one two three', 'two three', 0],
  ['<esc>02diw', 'one two three', 'two three', 0],
  ['<esc>0d3aw', 'one two three four', 'four', 0],
  ['<esc>0diW', 'a.b c', ' c', 0],
  ['<esc>0daW', 'a.b c', 'c', 0],
  ['<esc>0diw', 'a.b c', '.b c', 0],
  ['<esc>0diw', '', '', 0],
  ['<esc>0daw', '', '', 0],
  ['<esc>0x', 'a', '', 0],
  ['<esc>0diw', 'a', '', 0],
  ['<esc>0fhdi"', 'say "hi there" now', 'say "" now', 5],
  ['<esc>0fhda"', 'say "hi there" now', 'say now', 4],
  ['<esc>0di"', 'say "hi there" now', 'say "" now', 5],
  ['<esc>$di"', 'say "hi there" now', 'say "hi there" now', 17],
  ["<esc>0fhdi'", "say 'hi there' now", "say '' now", 5],
  ["<esc>0fhda'", "say 'hi there' now", 'say now', 4],
  ['<esc>$da"', 'say "hi"', 'say', 2],
  ['<esc>0fhdi"', String.raw`say "a\"b" now`, 'say "" now', 5],
  ['<esc>0di"', 'no quotes here', 'no quotes here', 0],
  ['<esc>0di"', 'one " only', 'one " only', 0],
  ['<esc>0yw$p', 'foo bar baz', 'foo bar bazfoo ', 14],
  ['<esc>0ywP', 'foo bar baz', 'foo foo bar baz', 3],
  ['<esc>0yyP', 'ab', 'abab', 1],
  ['<esc>0xp', 'foo bar baz', 'ofo bar baz', 1],
  ['<esc>0ddp', 'foo', 'foo', 2],
  ['<esc>0dw$p', 'foo bar baz', 'bar bazfoo ', 10],
  ['<esc>0dw2P', 'foo bar baz', 'foo foo bar baz', 7],
  ['<esc>0p', 'foo', 'foo', 0],
  ['<esc>0ybp', 'foo', 'foo', 0],
  ['<esc>0x', 'foo bar baz', 'oo bar baz', 0],
  ['<esc>03x', 'foo bar baz', ' bar baz', 0],
  ['<esc>20x', 'foo bar baz', 'foo bar ba', 9],
  ['<esc>020x', 'foo bar baz', '', 0],
  ['<esc>x', 'foo bar baz', 'foo bar ba', 9],
  ['<esc>X', 'foo bar baz', 'foo bar bz', 9],
  ['<esc>0X', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0rX', 'foo bar baz', 'Xoo bar baz', 0],
  ['<esc>03rX', 'foo bar baz', 'XXX bar baz', 2],
  ['<esc>020rX', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0~', 'foo bar baz', 'Foo bar baz', 1],
  ['<esc>04~', 'foo bar baz', 'FOO bar baz', 4],
  ['<esc>$3~', 'foo bar baz', 'foo bar baZ', 10],
  ['<esc>0x', '😀b', 'b', 0],
  ['<esc>$x', 'a😀', 'a', 0],
  ['<esc>0dw', '😀 b', 'b', 0],
])('it edits with %j on %j to leave %j with the caret at %i', (script, value, expected, caret) => {
  const ctx = setupTest();
  const field = ctx.run(value, script).field;

  expect({ value: field.value, caret: field.caret }).toStrictEqual({ value: expected, caret });
});

test.each<[string, string, string, number]>([
  ['<esc>0cwxx<esc>', 'foo bar baz', 'xx bar baz', 1],
  ['<esc>0c2wxx<esc>', 'foo bar baz', 'xx baz', 1],
  ['<esc>0wciwQ<esc>', 'foo bar baz', 'foo Q baz', 4],
  ['<esc>0wcawQ<esc>', 'foo bar baz', 'foo Qbaz', 4],
  ['<esc>0ccx<esc>', 'foo bar baz', 'x', 0],
  ['<esc>0wCx<esc>', 'foo bar baz', 'foo x', 4],
  ['<esc>0Sx<esc>', 'foo bar baz', 'x', 0],
  ['<esc>0sx<esc>', 'foo bar baz', 'xoo bar baz', 0],
  ['<esc>03sx<esc>', 'foo bar baz', 'x bar baz', 0],
  ['<esc>0cex<esc>', 'foo bar baz', 'x bar baz', 0],
  ['<esc>0cbx<esc>', 'foo bar baz', 'oo bar baz', 0],
  ['<esc>0wcbx<esc>', 'foo bar baz', 'xbar baz', 0],
  ['<esc>0cfbx<esc>', 'foo bar baz', 'xar baz', 0],
  ['<esc>0cwX<esc>', 'a b', 'X b', 0],
  ['<esc>0lcwX<esc>', 'a  b', 'aXb', 1],
  ['<esc>0wcwX<esc>', 'foo bar', 'foo X', 4],
  ['<esc>0fhci"X<esc>', 'say "hi there" now', 'say "X" now', 5],
  ['<esc>0ci"X<esc>', 'say "" now', 'say "X" now', 5],
  ['<esc>0cwX<esc>', '', 'X', 0],
  ['<esc>sX<esc>', '', 'X', 0],
  ['<esc>0iX<esc>', 'foo', 'Xfoo', 0],
  ['<esc>0aX<esc>', 'foo', 'fXoo', 1],
  ['<esc>0IX<esc>', '  foo', '  Xfoo', 2],
  ['<esc>0AX<esc>', 'foo', 'fooX', 3],
  ['<esc>0ixy<bs>z<esc>', 'foo', 'xzfoo', 1],
  ['<esc>0aX<esc>', '', 'X', 0],
])(
  'it changes text with %j on %j to leave %j with the caret at %i',
  (script, value, expected, caret) => {
    const ctx = setupTest();
    const field = ctx.run(value, script).field;

    expect({ value: field.value, caret: field.caret }).toStrictEqual({ value: expected, caret });
  },
);

test.each<[string, string, string, number]>([
  ['<esc>0dwu', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0dwdwu', 'foo bar baz', 'bar baz', 0],
  ['<esc>0dwdw2u', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0dwdwuu', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0dwuu', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0dwu<c-r>', 'foo bar baz', 'bar baz', 0],
  ['<esc>0dwdw2u<c-r>', 'foo bar baz', 'bar baz', 0],
  ['<esc>0dwdw2u2<c-r>', 'foo bar baz', 'baz', 0],
  ['<esc>0dwu<c-r><c-r>', 'foo bar baz', 'bar baz', 0],
  ['<esc>0dwux<c-r>', 'foo bar baz', 'oo bar baz', 0],
  ['<esc>0cwxyz<esc>u', 'foo bar baz', 'foo bar baz', 0],
  ['<esc>0cwxyz<esc>u<c-r>', 'foo bar baz', 'xyz bar baz', 2],
  ['<esc>0ixy<esc>u', 'foo', 'foo', 0],
  ['<esc>0ixy<esc>0iz<esc>u', 'foo', 'xyfoo', 0],
  ['<esc>0ixy<esc>0iz<esc>uu', 'foo', 'foo', 0],
  ['abc<esc>u', '', '', 0],
  ['abc<esc>u<c-r>', '', 'abc', 2],
  ['<esc>0xxu', 'abc', 'bc', 0],
  ['<esc>$dbu', 'foo bar baz', 'foo bar baz', 8],
  ['<esc>0ywu', 'foo', 'foo', 0],
  ['<esc>0u', 'foo', 'foo', 0],
  ['<esc>0<c-r>', 'foo', 'foo', 0],
  ['<esc>0rXu', 'foo', 'foo', 0],
  ['<esc>0~u', 'foo', 'foo', 0],
  ['<esc>0ywPu', 'foo', 'foo', 0],
  ['<esc>0cwxx<esc>w.u', 'foo bar baz', 'xx bar baz', 3],
])(
  'it undoes and redoes with %j on %j to leave %j with the caret at %i',
  (script, value, expected, caret) => {
    const ctx = setupTest();
    const field = ctx.run(value, script).field;

    expect({ value: field.value, caret: field.caret }).toStrictEqual({ value: expected, caret });
  },
);

test.each<[string, string, string]>([
  ['<esc>0cwxx<esc>w.', 'foo bar baz', 'xx xx baz'],
  ['<esc>0ciwA<esc>w.', 'foo bar baz', 'A A baz'],
  ['<esc>0x.', 'foo bar baz', 'o bar baz'],
  ['<esc>03x.', 'foo bar baz', 'r baz'],
  ['<esc>0dw.', 'foo bar baz', 'baz'],
  ['<esc>0iab<esc>.', 'foo', 'aabbfoo'],
  ['<esc>0Ax<esc>.', 'foo', 'fooxx'],
  ['<esc>0sQ<esc>l.', 'foo', 'QQo'],
  ['<esc>0rXl.', 'foo', 'XXo'],
  ['<esc>0~.', 'foo', 'FOo'],
  ['<esc>0yw.', 'foo', 'foo'],
  ['<esc>.', 'foo', 'foo'],
  ['<esc>0cwa<bs>b<esc>w.', 'foo bar', 'b b'],
  ['<esc>0ddp0.', 'foo', 'ffoooo'],
  ['<esc>0dwu.', 'foo bar baz', 'bar baz'],
  ['<esc>02x1.', 'abcdef', 'def'],
  ['<esc>02x3.', 'abcdefgh', 'fgh'],
  ['<esc>03iZ<esc>', 'abc', 'ZZZabc'],
  ['<esc>03ixy<esc>', 'abc', 'xyxyxyabc'],
  ['<esc>03iXY<left>Z<esc>', 'abc', 'XZYabc'],
  ['<esc>03iXY<a-left>Z<esc>', 'abc', 'ZXYabc'],
  ['<esc>02iZ<esc>w.', 'a b', 'ZZa ZZb'],
  ['<esc>0iXYZ<c-u>Q<esc>.', 'a', 'QQ'],
  ['<esc>0iXY<left>Z<esc>.', 'a', 'XZZYa'],
  ['<esc>0ahi<esc>2.', 'ab', 'ahihihib'],
])('it repeats the last change with %j on %j to leave %j', (script, value, expected) => {
  const ctx = setupTest();
  const field = ctx.run(value, script).field;

  expect(field.value).toBe(expected);
});

test.each<[string, string]>([
  ['<esc>0d<esc>', 'foo'],
  ['<esc>0dz', 'foo'],
  ['<esc>02d<esc>', 'foo'],
  ['<esc>0dj', 'foo'],
  ['<esc>0di<esc>', 'foo'],
  ['<esc>0diz', 'foo'],
  ['<esc>0f<esc>', 'foo'],
  ['<esc>0r<esc>', 'foo'],
  ['<esc>0g<esc>', 'foo'],
  ['<esc>0gg', 'foo'],
  ['<esc>0Z', 'foo'],
  ['<esc>0q', 'foo'],
  ['<esc>0d<bs>w', 'foo'],
  ['<esc>0d<c-w>w', 'foo'],
  ['<esc>0d<a-left>w', 'foo'],
  ['<esc>0r<right>', 'foo'],
  ['<esc>0f<right>', 'foo'],
  ['<esc>0<bs>', 'foo'],
  ['<esc>0<c-w>', 'foo'],
  ['<esc>0<c-u>', 'foo'],
])('it cancels or ignores %j and leaves the text of %j as it was', (script, value) => {
  const ctx = setupTest();
  const field = ctx.run(value, script).field;

  expect({ value: field.value, pending: field.vim?.pending }).toStrictEqual({
    value,
    pending: [],
  });
});

test('it leaves the cancelled operator a following key can start over from', () => {
  const ctx = setupTest();
  const field = ctx.run('foo bar', '<esc>0dz<esc>x').field;

  expect(field.value).toBe('oo bar');
});

test('it cancels the step on esc in normal mode once nothing waits', () => {
  const ctx = setupTest();
  const last = ctx.run('foo', '<esc><esc>').last;

  expect(last).toStrictEqual({ kind: 'cancel' });
});

test('it leaves insert mode on the first esc and cancels on the second', () => {
  const ctx = setupTest();

  expect([ctx.run('foo', '<esc>').last.kind, ctx.run('foo', '<esc>').mode]).toStrictEqual([
    'input',
    'normal',
  ]);
});

test('it clears a waiting operator on esc and keeps the step open', () => {
  const ctx = setupTest();
  const result = ctx.run('foo', '<esc>d<esc>');

  expect([result.last.kind, result.mode]).toStrictEqual(['input', 'normal']);
});

test.each<[string, string]>([
  ['<esc>0w<enter>', 'foo'],
  ['<enter>', 'foo'],
  ['<esc><enter>', 'foo'],
])('it submits the text on enter after %j', (script, value) => {
  const ctx = setupTest();

  expect(ctx.run(value, script).last).toStrictEqual({ kind: 'submit', value });
});

test('it reports the leader key in normal mode', () => {
  const ctx = setupTest();

  expect(ctx.run('foo', `<esc>${KEYS.ctrlSpace}`).last).toStrictEqual({ kind: 'leader' });
});

test.each<[string, string, string, number]>([
  ['xy', 'foox', 'fooxxy', 6],
  ['<bs>', 'foo', 'fo', 2],
  ['<c-u>', 'foo', '', 0],
  ['<c-w>', 'foo bar/baz', 'foo bar/', 8],
  ['<a-left>x', 'foo bar', 'foo xbar', 5],
  ['<left>x', 'foo', 'foxo', 3],
  ['<a-left><a-right>x', 'foo bar', 'foo barx', 8],
])(
  'it takes the insert key %j as the standard keymap does on %j',
  (script, value, expected, caret) => {
    const ctx = setupTest();
    const result = ctx.run(value, script);

    expect({
      value: result.field.value,
      caret: result.field.caret,
      mode: result.mode,
    }).toStrictEqual({
      value: expected,
      caret,
      mode: 'insert',
    });
  },
);

test.each<[string, string, TextEdit]>([
  ['j', 'foo', { kind: 'move', delta: 1 }],
  ['k', 'foo', { kind: 'move', delta: -1 }],
  ['<down>', 'foo', { kind: 'move', delta: 1 }],
  ['<up>', 'foo', { kind: 'move', delta: -1 }],
])('it moves the list with %j in normal mode', (script, value, expected) => {
  const ctx = setupTest();

  expect(ctx.run(value, `<esc>${script}`, true).last).toStrictEqual(expected);
});

test.each<[string, 'first' | 'last' | 'page-down' | 'page-up']>([
  ['gg', 'first'],
  ['G', 'last'],
  ['<c-d>', 'page-down'],
  ['<c-u>', 'page-up'],
])('it jumps the list with %j in normal mode', (script, to) => {
  const ctx = setupTest();
  const last = ctx.run('foo', `<esc>${script}`, true).last;
  const landed = last.kind === 'jump' ? last.to : null;

  expect({ kind: last.kind, to: landed }).toStrictEqual({ kind: 'jump', to });
});

test('it clears the pending g once gg has jumped to the first row', () => {
  const ctx = setupTest();
  const last = ctx.run('foo', '<esc>gg', true).last;
  const pending = last.kind === 'jump' ? last.field.vim?.pending : null;

  expect(pending).toStrictEqual([]);
});

test.each<[string, string]>([
  ['j', 'foo'],
  ['k', 'foo'],
  ['G', 'foo'],
  ['gg', 'foo'],
  ['<c-d>', 'foo'],
  ['<down>', 'foo'],
  ['3j', 'foo'],
  ['dj', 'foo'],
])('it takes %j as no list key on a screen without a list', (script, value) => {
  const ctx = setupTest();
  const last = ctx.run(value, `<esc>${script}`, false).last;

  expect(last.kind).not.toBe('move');
  expect(last.kind).not.toBe('jump');
});

test('it clears the filter and enters insert mode on slash in a list', () => {
  const ctx = setupTest();
  const result = ctx.run('foo', '<esc>/x', true);

  expect({ value: result.field.value, mode: result.mode }).toStrictEqual({
    value: 'x',
    mode: 'insert',
  });
});

test.each<[string, string]>([
  ['<esc>iX', 'foXo'],
  ['<esc>AX', 'fooX'],
  ['<esc>IX', 'Xfoo'],
  ['<esc>aX', 'fooX'],
])('it enters insert mode with %j on a list step and types into the filter', (script, expected) => {
  const ctx = setupTest();
  const result = ctx.run('foo', script, true);

  expect({ value: result.field.value, mode: result.mode }).toStrictEqual({
    value: expected,
    mode: 'insert',
  });
});

test('it applies a normal-mode edit to the filter text on a list step', () => {
  const ctx = setupTest();

  expect(ctx.run('foo bar', '<esc>0dw', true).field.value).toBe('bar');
});

test('it leaves ctrl-r to a list step when nothing was undone', () => {
  const ctx = setupTest();

  expect(ctx.run('', 'abc<esc>u<c-r>', true).last.kind).toBe('input');
  expect(ctx.run('foo', '<esc>0<c-r>', true).last).toStrictEqual({ kind: 'none' });
});

test('it draws no scroll jump when a normal-mode key changes nothing', () => {
  const ctx = setupTest();

  expect(ctx.run('foo', '<esc>0h', true).last).toStrictEqual({ kind: 'none' });
});

test('it keeps the unnamed register per field', () => {
  const ctx = setupTest();
  const first = ctx.run('foo', '<esc>0yw').field;
  const second = ctx.run('bar', '<esc>0p').field;

  expect([first.vim?.register, second.value]).toStrictEqual(['foo', 'bar']);
});

test('it lets x act after a g on a step with no list', () => {
  const ctx = setupTest();

  expect(ctx.run('abc', '<esc>0gx').field.value).toBe('bc');
});

test('it reads the keys after an esc in the same chunk as typed keys', () => {
  const edit = planTextEdit(Buffer.from(`${KEYS.esc}0x`), buildTextField('abc'), {
    isLeaderKey: () => false,
    keymap: 'vim',
    moves: false,
    width: 80,
  });

  const result = edit.kind === 'input' ? [edit.value, edit.vim?.mode] : edit.kind;

  expect(result).toStrictEqual(['bc', 'normal']);
});

test.each<[number, string, number]>([
  [1000, '<esc>0yy1000p', 100_000],
  [1000, '<esc>0yy1000p1000p', 100_000],
  [1000, '<esc>0yy1000p0yy1000p', 100_000],
  [99_999, '<esc>0yyp', 99_999],
  [99_998, '<esc>03iZ<esc>', 100_000],
  [99_999, '<esc>03iZ<esc>', 100_000],
])(
  'it stops the copies at the 100,000-character limit for a field of %i chars after %j',
  (length, script, expected) => {
    const ctx = setupTest();
    const field = ctx.run('x'.repeat(length), script).field;

    expect(field.value.length).toBe(expected);
  },
);
