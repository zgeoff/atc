import { expect, test } from 'bun:test';
import { isUsageLimitText } from './is-usage-limit-text';

test.each([
  { text: "You've hit your weekly limit · resets Dec 12, 5pm", expected: true },
  { text: "API Error: You've hit your session limit · resets 3pm", expected: true },
  { text: "  You're out of extra usage · add funds to continue", expected: true },
  { text: 'API Error: Request rejected (429) · retry later', expected: false },
  { text: 'error_max_turns', expected: false },
  { text: "The tests say you've hit your quota of retries", expected: false },
])('it reads "$text" as a usage limit: $expected', (row) => {
  expect(isUsageLimitText(row.text, ["You've hit your", "You're out of extra usage"])).toBe(
    row.expected,
  );
});
