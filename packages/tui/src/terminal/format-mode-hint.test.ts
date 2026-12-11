import { expect, test } from 'bun:test';
import { formatModeHint } from './format-mode-hint';
import { buildVimState } from './text-field';

test.each<[string, string]>([
  ['↑↓ move · ⏎ select · esc cancel', 'NORMAL · j/k move · ⏎ select · esc cancel'],
  [
    'type to filter, or a path (/ ~ .) · ↑↓ move · ⏎ select · esc back',
    'NORMAL · i or / to type · j/k move · ⏎ select · esc back',
  ],
  [
    'type to filter · ⏎ select · ^r refresh · esc back',
    'NORMAL · i or / to type · ⏎ select · ^r refresh · esc back',
  ],
  ['session name · ⏎ accept · esc back', 'NORMAL · session name · ⏎ accept · esc back'],
])('it names the mode and the keys of a normal-mode field in the hint %j', (hint, expected) => {
  const vim = { ...buildVimState({ value: '', caret: 0 }), mode: 'normal' as const };

  expect(formatModeHint(hint, { vim })).toBe(expected);
});

test.each<[string]>([['↑↓ move · esc back']])(
  'it leaves the hint %j alone for a field in insert mode',
  (hint) => {
    expect(formatModeHint(hint, { vim: buildVimState({ value: '', caret: 0 }) })).toBe(hint);
    expect(formatModeHint(hint, {})).toBe(hint);
  },
);
