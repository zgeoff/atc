import { expect, test } from 'bun:test';
import { hashSessionID } from './hash-session-id';

test('it gives 10 hex characters for a UUID and for a short id', () => {
  expect([
    hashSessionID('0b0d3c0e-7b6a-4d5e-9a41-0123456789ab'),
    hashSessionID('abcdefghij'),
  ]).toSatisfyAll((hash: string) => /^[0-9a-f]{10}$/u.test(hash));
});

test('it gives the same hash for the same id', () => {
  expect(hashSessionID('abcdefghij')).toBe(hashSessionID('abcdefghij'));
});

test('it gives another hash for another id', () => {
  expect(hashSessionID('abcdefghij')).not.toBe(hashSessionID('abcdefghik'));
});
