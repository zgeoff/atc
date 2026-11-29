import { expect, test } from 'bun:test';
import { mintSessionID } from './mint-session-id';

test('it mints 10 lowercase letters and digits that start with a letter', () => {
  const id = mintSessionID();

  expect(id).toMatch(/^[a-z][\da-z]{9}$/u);
});

test('it never mints the same id twice in a row', () => {
  const first = mintSessionID();
  const second = mintSessionID();

  expect(second).not.toBe(first);
});
