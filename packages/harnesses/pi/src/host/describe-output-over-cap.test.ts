import { expect, test } from 'bun:test';
import { describeOutputOverCap } from './describe-output-over-cap';

test('it accepts an output of exactly 1 MiB by default', () => {
  // JSON.stringify of a string adds two quote characters.
  expect(describeOutputOverCap('n'.repeat(1024 * 1024 - 2))).toBeNull();
});

test('it names 1 MiB for an output one byte over the default cap', () => {
  expect(describeOutputOverCap('n'.repeat(1024 * 1024 - 1))).toBe(
    'the structured output is larger than 1 MiB',
  );
});

test('it names the bytes for an output over a custom cap', () => {
  expect(describeOutputOverCap('n'.repeat(10), 8)).toBe(
    'the structured output is larger than 8 bytes',
  );
});
