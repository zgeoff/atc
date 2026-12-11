import { expect, test } from 'bun:test';
import { planInputScroll } from './plan-input-scroll';

test.each([
  ['a value shorter than the box', { value: 'short', caret: 3, scroll: 0 }, 0],
  [
    'a caret moving left inside a middle window',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 11, scroll: 8 },
    8,
  ],
  [
    'a caret moving right inside a middle window',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 15, scroll: 8 },
    8,
  ],
  [
    'a caret moving left inside the tail',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 20, scroll: 17 },
    17,
  ],
  [
    'a caret moving right inside the head',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 5, scroll: 0 },
    0,
  ],
  [
    'a caret leaving the window on the left',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 7, scroll: 8 },
    7,
  ],
  [
    'a caret leaving the window on the right',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 16, scroll: 8 },
    9,
  ],
  [
    'a caret leaving the head on the right',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 9, scroll: 0 },
    2,
  ],
  [
    'a caret jumping to the start from a middle window',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 0, scroll: 8 },
    0,
  ],
  [
    'a caret jumping to the end from the head',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 26, scroll: 0 },
    17,
  ],
  [
    'typing at the end, which keeps the tail in view',
    { value: 'abcdefghijklmnopqrstuvwxyz!', caret: 27, scroll: 17 },
    18,
  ],
  ['a field cleared with ctrl-u', { value: '', caret: 0, scroll: 17 }, 0],
  [
    'a prefilled value, whose scroll starts past the end',
    { value: 'abcdefghijklmnopqrstuvwxyz', caret: 26, scroll: 26 },
    17,
  ],
  [
    'a caret leaving the head past an emoji, which the window keeps whole',
    { value: 'a😀bcdefghijklmnopqrstuvwxyz', caret: 9, scroll: 0 },
    3,
  ],
])('it scrolls a box 10 wide for %s', (_, field, expected) => {
  expect(planInputScroll(field.value, field.caret, field.scroll, 10)).toStrictEqual(expected);
});
