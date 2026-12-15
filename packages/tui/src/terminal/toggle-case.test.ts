import { expect, test } from 'bun:test';
import { toggleCase } from './toggle-case';

test.each<[string, string]>([
  ['foo', 'FOO'],
  ['Foo1-', 'fOO1-'],
  ['', ''],
])('it toggles the case of %j to %j', (text, expected) => {
  expect(toggleCase(text)).toBe(expected);
});
