import { clampNormalCaret } from './get-char-before';
import { pushSnapshot } from './push-snapshot';
import { settleField } from './settle-field';
import type { TextField, VimState } from './text-field';

// Runs `u`: takes back the last count changes, each of which moves to the redo stack.
export function applyUndo(field: TextField, idle: VimState, count: number): TextField {
  return stepHistory(field, idle, count, 'undo');
}

// Runs Ctrl-R: puts back the last count changes that `u` took back.
export function applyRedo(field: TextField, idle: VimState, count: number): TextField {
  return stepHistory(field, idle, count, 'redo');
}

function stepHistory(
  field: TextField,
  idle: VimState,
  count: number,
  direction: 'undo' | 'redo',
): TextField {
  let value = field.value;
  let caret = field.caret;
  let undo = idle.undo;
  let redo = idle.redo;

  for (let step = 0; step < count; step += 1) {
    const snapshot = (direction === 'undo' ? undo : redo).at(-1);

    if (snapshot === undefined) {
      break;
    }

    if (direction === 'undo') {
      redo = pushSnapshot(redo, { value, caret });
      undo = undo.slice(0, -1);
    } else {
      undo = pushSnapshot(undo, { value, caret });
      redo = redo.slice(0, -1);
    }

    value = snapshot.value;
    caret = snapshot.caret;
  }

  if (undo === idle.undo && redo === idle.redo) {
    return settleField(field, idle, field.value, field.caret);
  }

  return { ...field, value, caret: clampNormalCaret(value, caret), vim: { ...idle, undo, redo } };
}
