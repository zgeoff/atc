import { getCharBefore } from './get-char-before';
import { pushSnapshot } from './push-snapshot';
import { readVimState } from './read-vim-state';
import type { TextField } from './text-field';

// Leaves insert mode: the caret steps back one character, and the visit's text becomes one undo
// step and the change that `.` repeats.
export function leaveInsertMode(field: TextField): TextField {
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
