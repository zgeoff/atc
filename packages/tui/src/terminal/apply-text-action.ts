import { match } from 'ts-pattern';
import { applyNormalCommand } from './apply-normal-command';
import { getCharAfter, getCharBefore, getWordAfter, getWordBefore } from './get-char-before';
import type { TextAction } from './key-plan';
import { leaveInsertMode } from './leave-insert-mode';
import type { NormalCommand } from './normal-command';
import { readVimState } from './read-vim-state';
import type { InsertVisit, TextField } from './text-field';

// The edits both keymaps share. A field that the action leaves as it was comes back as the same
// object.
export function applyTextAction(field: TextField, action: TextAction): TextField {
  const value = field.value;
  const caret = field.caret;

  return match(action)
    .with({ type: 'insert' }, (insert) =>
      moveTo(
        field,
        value.slice(0, caret) + insert.text + value.slice(caret),
        caret + insert.text.length,
      ),
    )
    .with({ type: 'delete-char-before' }, () => {
      const start = getCharBefore(value, caret);

      return moveTo(field, value.slice(0, start) + value.slice(caret), start);
    })
    .with({ type: 'delete-word-before' }, () => {
      const start = getWordBefore(value, caret);

      return moveTo(field, value.slice(0, start) + value.slice(caret), start);
    })
    .with({ type: 'clear' }, () => moveTo(field, '', 0))
    .with({ type: 'caret-char-left' }, () => moveTo(field, value, getCharBefore(value, caret)))
    .with({ type: 'caret-char-right' }, () => moveTo(field, value, getCharAfter(value, caret)))
    .with({ type: 'caret-word-left' }, () => moveTo(field, value, getWordBefore(value, caret)))
    .with({ type: 'caret-word-right' }, () => moveTo(field, value, getWordAfter(value, caret)))
    .with({ type: 'enter-normal' }, { type: 'set-pending' }, { type: 'normal' }, () => field)
    .exhaustive();
}

// The same actions for the vim keymap, which also keeps the text typed in an insert visit for `.`
// and takes the actions that only modes have.
export function applyVimAction(field: TextField, action: TextAction): TextField {
  return match(action)
    .with({ type: 'enter-normal' }, () => leaveInsertMode(field))
    .with({ type: 'normal' }, (normal) => applyNormalCommand(field, normal.command))
    .with({ type: 'set-pending' }, (pend) => applySetPending(field, pend.pending))
    .otherwise((edit) => {
      const edited = applyTextAction(field, edit);

      if (edited === field) {
        return field;
      }

      const vim = readVimState(field);

      return { ...edited, vim: { ...vim, visit: trackTyped(vim.visit, edit, [field, edited]) } };
    });
}

function applySetPending(field: TextField, pending: readonly string[]): TextField {
  const vim = readVimState(field);

  const same =
    vim.pending.length === pending.length && vim.pending.every((key, at) => key === pending[at]);

  return same ? field : { ...field, vim: { ...vim, pending } };
}

function moveTo(field: TextField, value: string, caret: number): TextField {
  if (value === field.value && caret === field.caret) {
    return field;
  }

  return { ...field, value, caret };
}

// Keeps the text the visit typed, which `.` types again.
function trackTyped(
  visit: InsertVisit | null,
  action: TextAction,
  edit: readonly [before: TextField, after: TextField],
): InsertVisit | null {
  if (visit === null) {
    return visit;
  }

  if (action.type === 'insert') {
    return { ...visit, typed: visit.typed + action.text };
  }

  // A caret move or a bulk delete cuts the typed text off from the caret, so what `.` types again
  // starts anew, as vim starts a new insert after an arrow key. The arrow also drops the count, so
  // `3ix<Left>` types no extra copies.
  if (isCaretMove(action)) {
    return { ...visit, command: dropInsertCount(visit.command), typed: '' };
  }

  if (action.type !== 'delete-char-before') {
    return { ...visit, typed: '' };
  }

  if (edit[0].value !== edit[1].value && visit.typed !== '') {
    const keep = getCharBefore(visit.typed, visit.typed.length);

    return { ...visit, typed: visit.typed.slice(0, keep) };
  }

  return visit;
}

function isCaretMove(action: TextAction): boolean {
  return (
    action.type === 'caret-char-left' ||
    action.type === 'caret-char-right' ||
    action.type === 'caret-word-left' ||
    action.type === 'caret-word-right'
  );
}

function dropInsertCount(command: NormalCommand | null): NormalCommand | null {
  return command?.kind === 'insert' ? { ...command, count: 1 } : command;
}
