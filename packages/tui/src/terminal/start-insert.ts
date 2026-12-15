import type { NormalCommand } from './normal-command';
import type { TextField, VimState } from './text-field';

// Enters insert mode with the text and caret given. The visit's undo step covers the command that
// began it, so it starts from the field as the command found it.
export function startInsert(
  field: TextField,
  idle: VimState,
  change: Readonly<{ value: string; caret: number; start: number }>,
  command: NormalCommand,
): TextField {
  return {
    ...field,
    value: change.value,
    caret: change.caret,
    vim: {
      ...idle,
      mode: 'insert',
      visit: {
        before: { value: field.value, caret: Math.min(field.caret, change.start) },
        command,
        typed: '',
      },
    },
  };
}
