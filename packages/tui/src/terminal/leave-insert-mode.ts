import { fitRepeat } from './fit-repeat';
import { getCharBefore } from './get-char-before';
import { pushSnapshot } from './push-snapshot';
import { readVimState } from './read-vim-state';
import type { TextField } from './text-field';

// Leaves insert mode: an insert command with a count types its text again, the caret steps back one
// character, and the visit's text becomes one undo step and the change that `.` repeats.
export function leaveInsertMode(entered: TextField): TextField {
  const field = repeatTyped(entered);
  const vim = readVimState(field);
  const visit = vim.visit;
  const changed = visit !== null && field.value !== visit.before.value;
  const repeatable = visit?.command ?? null;

  return {
    ...field,
    caret: getCharBefore(field.value, field.caret),
    vim: {
      ...vim,
      mode: 'normal',
      pending: [],
      visit: null,
      undo: changed ? pushSnapshot(vim.undo, visit.before) : vim.undo,
      redo: changed ? [] : vim.redo,
      lastChange:
        repeatable === null || visit === null
          ? vim.lastChange
          : { command: repeatable, typed: visit.typed },
    },
  };
}

// `3ix` types `x` once, and the other two copies come as the visit ends.
function repeatTyped(field: TextField): TextField {
  const visit = readVimState(field).visit;
  const command = visit?.command;

  if (visit === null || command?.kind !== 'insert' || command.count < 2 || visit.typed === '') {
    return field;
  }

  const copies = fitRepeat(field.value.length - visit.typed.length, visit.typed, command.count);
  const extra = visit.typed.repeat(Math.max(0, copies - 1));

  return {
    ...field,
    value: field.value.slice(0, field.caret) + extra + field.value.slice(field.caret),
    caret: field.caret + extra.length,
  };
}
