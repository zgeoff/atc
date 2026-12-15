import { expect, test } from 'bun:test';
import { findTextObject } from './find-text-object';
import type { TextObject } from './normal-command';

test.each<[string, number, TextObject, [number, number] | null]>([
  ['foo bar', 1, { object: 'word', around: false }, [0, 3]],
  ['foo bar', 3, { object: 'word', around: false }, [3, 4]],
  ['foo bar', 1, { object: 'word', around: true }, [0, 4]],
  ['foo bar', 5, { object: 'word', around: true }, [3, 7]],
  ['foo bar', 3, { object: 'word', around: true }, [3, 7]],
  ['foo.bar', 1, { object: 'WORD', around: false }, [0, 7]],
  ['foo.bar', 1, { object: 'word', around: false }, [0, 3]],
  ['foo bar', 7, { object: 'word', around: false }, null],
  ['', 0, { object: 'word', around: false }, null],
  ['a "b c" d', 3, { object: '"', around: false }, [3, 6]],
  ['a "b c" d', 0, { object: '"', around: false }, [3, 6]],
  ['a "b c" d', 3, { object: '"', around: true }, [2, 8]],
  ['a "b c"', 3, { object: '"', around: true }, [1, 7]],
  ['a "b c" d', 8, { object: '"', around: false }, null],
  ['a "" d', 2, { object: '"', around: false }, [3, 3]],
  ["'a' 'b'", 5, { object: "'", around: false }, [5, 6]],
  ['"a" "b"', 5, { object: '"', around: false }, [5, 6]],
])('it finds the text object in %j at %i (%j) as %j', (value, caret, textObject, expected) => {
  const found = findTextObject(value, caret, textObject, 1);
  const range = found === null ? null : [found.start, found.end];

  expect(range).toStrictEqual(expected);
});
