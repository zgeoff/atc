import { expect, test } from 'bun:test';
import { getFirstNonBlank, getWordBack, getWordEnd, getWordNext } from './get-word-next';

test.each<{ value: string; from: number; big: boolean; count: number; expected: number }>([
  { value: 'foo bar', from: 0, big: false, count: 1, expected: 4 },
  { value: 'foo bar', from: 4, big: false, count: 1, expected: 7 },
  { value: 'foo.bar', from: 0, big: false, count: 1, expected: 3 },
  { value: 'foo.bar', from: 0, big: true, count: 1, expected: 7 },
  { value: 'foo  ', from: 0, big: false, count: 1, expected: 5 },
  { value: '', from: 0, big: false, count: 1, expected: 0 },
  { value: 'a b c', from: 0, big: false, count: 2, expected: 4 },
  { value: 'a b c', from: 0, big: false, count: 9, expected: 5 },
  { value: '😀 b', from: 0, big: false, count: 1, expected: 3 },
])('it moves a word forward from $from in $value (big $big, count $count) to $expected', (row) => {
  expect(getWordNext(row.value, row.from, row.big, row.count)).toBe(row.expected);
});

test.each<{ value: string; from: number; big: boolean; count: number; expected: number }>([
  { value: 'foo bar', from: 7, big: false, count: 1, expected: 4 },
  { value: 'foo bar', from: 4, big: false, count: 1, expected: 0 },
  { value: 'foo bar', from: 0, big: false, count: 1, expected: 0 },
  { value: 'foo.bar', from: 7, big: false, count: 1, expected: 4 },
  { value: 'foo.bar', from: 7, big: true, count: 1, expected: 0 },
  { value: '  foo', from: 5, big: false, count: 1, expected: 2 },
  { value: 'a b c', from: 5, big: false, count: 2, expected: 2 },
])('it moves a word back from $from in $value (big $big, count $count) to $expected', (row) => {
  expect(getWordBack(row.value, row.from, row.big, row.count)).toBe(row.expected);
});

test.each<{
  value: string;
  from: number;
  big: boolean;
  count: number;
  stayAtEnd: boolean;
  expected: number;
}>([
  { value: 'foo bar', from: 0, big: false, count: 1, stayAtEnd: false, expected: 2 },
  { value: 'foo bar', from: 2, big: false, count: 1, stayAtEnd: false, expected: 6 },
  { value: 'foo bar', from: 2, big: false, count: 1, stayAtEnd: true, expected: 2 },
  { value: 'foo bar', from: 1, big: false, count: 1, stayAtEnd: true, expected: 2 },
  { value: 'foo bar', from: 0, big: false, count: 5, stayAtEnd: false, expected: 6 },
  { value: 'foo.bar', from: 0, big: false, count: 1, stayAtEnd: false, expected: 2 },
  { value: 'foo.bar', from: 0, big: true, count: 1, stayAtEnd: false, expected: 6 },
  { value: 'a b', from: 0, big: false, count: 1, stayAtEnd: true, expected: 0 },
])(
  'it finds a word end from $from in $value (big $big, count $count, stay $stayAtEnd) at $expected',
  (row) => {
    expect(
      getWordEnd(row.value, row.from, { big: row.big, count: row.count, stayAtEnd: row.stayAtEnd }),
    ).toBe(row.expected);
  },
);

test.each<[string, number]>([
  ['  foo', 2],
  ['foo', 0],
  ['   ', 2],
  ['', 0],
])('it finds the first non-blank character of %j at %i', (value, expected) => {
  expect(getFirstNonBlank(value)).toBe(expected);
});
