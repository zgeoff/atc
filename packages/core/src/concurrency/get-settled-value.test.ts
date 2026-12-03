import { expect, test } from 'bun:test';
import { getSettledValue } from './get-settled-value';

test('it returns the value of a fulfilled result', () => {
  expect(getSettledValue({ status: 'fulfilled', value: 'remote-vm-a' })).toBe('remote-vm-a');
});

test('it throws the reason of a rejected result', () => {
  const reason = new Error('vm-host did not answer');

  expect(() => getSettledValue({ status: 'rejected', reason })).toThrow(reason);
});
