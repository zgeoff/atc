import { commitChange } from './commit-change';
import { fitRepeat } from './fit-repeat';
import { getCharAfter, getCharBefore } from './get-char-before';
import type { NormalCommand } from './normal-command';
import { settleField } from './settle-field';
import type { TextField, VimState } from './text-field';

// Runs `p` and `P`: puts the register in the text count times, fewer when the field would pass its
// limit, and leaves the caret on its last character.
export function applyPaste(
  field: TextField,
  idle: VimState,
  command: Extract<NormalCommand, { readonly kind: 'paste' }>,
): TextField {
  const value = field.value;
  const caret = field.caret;

  if (idle.register === '') {
    return settleField(field, idle, value, caret);
  }

  const text = idle.register.repeat(fitRepeat(value.length, idle.register, command.count));
  const position = command.before || value === '' ? caret : getCharAfter(value, caret);

  return commitChange(
    field,
    idle,
    {
      value: value.slice(0, position) + text + value.slice(position),
      caret: position + getCharBefore(text, text.length),
      start: Math.min(caret, position),
    },
    command,
  );
}
