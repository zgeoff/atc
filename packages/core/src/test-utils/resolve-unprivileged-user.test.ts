import { expect, test } from 'bun:test';
import { resolveUnprivilegedUser } from './resolve-unprivileged-user';

test('it names a user that is not root', () => {
  expect(resolveUnprivilegedUser().uid).not.toBe(0);
});
