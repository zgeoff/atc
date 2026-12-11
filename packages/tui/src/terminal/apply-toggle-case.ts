import { commitChange } from './commit-change';
import { clampNormalCaret, getCharAfter } from './get-char-before';
import type { NormalCommand } from './normal-command';
import type { TextField, VimState } from './text-field';
import { toggleCase } from './toggle-case';

// Runs `~`: flips the case of the count characters from the caret, and moves past them.
export function applyToggleCase(
  field: TextField,
  idle: VimState,
  command: Extract<NormalCommand, { readonly kind: 'toggle-case' }>,
): TextField {
  const value = field.value;
  const caret = field.caret;
  let end = caret;

  for (let step = 0; step < command.count && end < value.length; step += 1) {
    end = getCharAfter(value, end);
  }

  const toggled = value.slice(0, caret) + toggleCase(value.slice(caret, end)) + value.slice(end);

  return commitChange(
    field,
    idle,
    { value: toggled, caret: clampNormalCaret(toggled, end), start: caret },
    command,
  );
}
