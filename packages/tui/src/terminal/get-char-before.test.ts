import { expect, test } from 'bun:test';
import { clampNormalCaret, getCharAfter, getCharBefore, getLastCharStart } from './get-char-before';

test.each<[string, number, number]>([
  ['foo', 3, 2],
  ['foo', 0, 0],
  ['a😀', 3, 1],
  ['a😀', 1, 0],
])('it steps back from %j at %i to %i', (value, caret, expected) => {
  expect(getCharBefore(value, caret)).toBe(expected);
});

test.each<[string, number, number]>([
  ['foo', 0, 1],
  ['foo', 3, 3],
  ['a😀', 1, 3],
])('it steps forward from %j at %i to %i', (value, caret, expected) => {
  expect(getCharAfter(value, caret)).toBe(expected);
});

test.each<[string, number, number]>([
  ['foo', 3, 2],
  ['foo', 1, 1],
  ['', 0, 0],
  ['', 5, 0],
  ['a😀', 3, 1],
  ['a😀', 2, 1],
])('it clamps the normal-mode caret of %j at %i to %i', (value, caret, expected) => {
  expect(clampNormalCaret(value, caret)).toBe(expected);
});

test.each<[string, number]>([
  ['', 0],
  ['abc', 2],
  ['a😀', 1],
])('it finds the last character of %j at %i', (value, expected) => {
  expect(getLastCharStart(value)).toBe(expected);
});
