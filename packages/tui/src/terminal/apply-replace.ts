import { commitChange } from './commit-change';
import { getCharAfter } from './get-char-before';
import type { NormalCommand } from './normal-command';
import { settleField } from './settle-field';
import type { TextField, VimState } from './text-field';

// Runs `r`: swaps the count characters from the caret for one character, or does nothing when
// fewer remain.
export function applyReplace(
  field: TextField,
  idle: VimState,
  command: Extract<NormalCommand, { readonly kind: 'replace' }>,
): TextField {
  const value = field.value;
  const caret = field.caret;
  let end = caret;

  for (let step = 0; step < command.count; step += 1) {
    if (end >= value.length) {
      return settleField(field, idle, value, caret);
    }

    end = getCharAfter(value, end);
  }

  const replaced = command.char.repeat(command.count);

  return commitChange(
    field,
    idle,
    {
      value: value.slice(0, caret) + replaced + value.slice(end),
      caret: caret + replaced.length - command.char.length,
      start: caret,
    },
    command,
  );
}
