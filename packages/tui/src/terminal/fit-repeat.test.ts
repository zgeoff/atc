import { expect, test } from 'bun:test';
import { fitRepeat } from './fit-repeat';

test.each<[number, string, number, number]>([
  [0, 'ab', 3, 3],
  [0, '', 1000, 0],
  [99_990, 'ab', 1000, 5],
  [99_999, 'ab', 1000, 0],
  [100_000, 'ab', 1000, 0],
  [500_000, 'ab', 2, 0],
  [1000, 'x'.repeat(1000), 1000, 99],
])('it fits a repeat of %j chars with %j x%i to %i copies', (length, text, count, expected) => {
  expect(fitRepeat(length, text, count)).toBe(expected);
});
