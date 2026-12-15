import type { NormalCommand } from './normal-command';
import { pushSnapshot } from './push-snapshot';
import { settleField } from './settle-field';
import type { TextField, VimState } from './text-field';

// Puts a change in the text as one undo step that `.` repeats. `start` is where the change begins,
// which is where an undo puts the caret back.
export function commitChange(
  field: TextField,
  idle: VimState,
  change: Readonly<{ value: string; caret: number; start: number }>,
  command: NormalCommand,
): TextField {
  if (change.value === field.value) {
    return settleField(field, idle, change.value, change.caret);
  }

  return {
    ...field,
    value: change.value,
    caret: change.caret,
    vim: {
      ...idle,
      undo: pushSnapshot(idle.undo, { value: field.value, caret: change.start }),
      redo: [],
      lastChange: { command, typed: '' },
    },
  };
}
