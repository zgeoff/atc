import { expect, test } from 'bun:test';
import { isUsageLimitEvent } from './is-usage-limit-event';

test.each([
  { info: { status: 'rejected' }, expected: true },
  { info: { status: 'rejected', overageStatus: 'rejected' }, expected: true },
  { info: { status: 'rejected', overageStatus: 'allowed' }, expected: false },
  { info: { status: 'rejected', overageStatus: 'allowed_warning' }, expected: false },
  { info: { status: 'allowed_warning' }, expected: false },
  { info: { status: 'allowed' }, expected: false },
])('it reads a rate limit event of $info as a usage limit: $expected', (row) => {
  expect(isUsageLimitEvent(row.info)).toBe(row.expected);
});
