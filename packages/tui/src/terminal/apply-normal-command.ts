import { match } from 'ts-pattern';
import { applyOperate } from './apply-operate';
import { applyPaste } from './apply-paste';
import { applyReplace } from './apply-replace';
import { applyToggleCase } from './apply-toggle-case';
import { applyRedo, applyUndo } from './apply-undo';
import { clampNormalCaret, getCharAfter } from './get-char-before';
import { isBlankAt } from './get-char-class';
import { getFirstNonBlank } from './get-word-next';
import { leaveInsertMode } from './leave-insert-mode';
import type { NormalCommand } from './normal-command';
import { readVimState } from './read-vim-state';
import { resolveMotion } from './resolve-motion';
import { settleField } from './settle-field';
import { startInsert } from './start-insert';
import type { TextField, VimState } from './text-field';

// A change in the text is one undo step, and a command that starts an insert visit leaves its undo
// step to the end of the visit.
export function applyNormalCommand(field: TextField, command: NormalCommand): TextField {
  const vim = readVimState(field);
  const idle: VimState = vim.pending.length === 0 ? vim : { ...vim, pending: [] };

  return match(command)
    .with({ kind: 'motion' }, (motion) => applyMotion(field, idle, motion))
    .with({ kind: 'operate' }, (operate) => applyOperate(field, idle, operate))
    .with({ kind: 'replace' }, (replace) => applyReplace(field, idle, replace))
    .with({ kind: 'toggle-case' }, (toggle) => applyToggleCase(field, idle, toggle))
    .with({ kind: 'paste' }, (paste) => applyPaste(field, idle, paste))
    .with({ kind: 'insert' }, (insert) => applyInsert(field, idle, insert))
    .with({ kind: 'undo' }, (undo) => applyUndo(field, idle, undo.count))
    .with({ kind: 'redo' }, (redo) => applyRedo(field, idle, redo.count))
    .with({ kind: 'repeat' }, (repeat) => applyRepeat(field, idle, repeat))
    .with({ kind: 'clear-filter' }, () =>
      startInsert(field, idle, { value: '', caret: 0, start: 0 }, command),
    )
    .exhaustive();
}

function applyMotion(
  field: TextField,
  idle: VimState,
  command: Extract<NormalCommand, { readonly kind: 'motion' }>,
): TextField {
  const result = resolveMotion(field.value, field.caret, command.motion, {
    count: command.count,
    lastFind: idle.lastFind,
    forOperator: false,
  });

  if (result === null) {
    return settleField(field, idle, field.value, field.caret);
  }

  const vim: VimState = result.find === null ? idle : { ...idle, lastFind: result.find };

  return settleField(field, vim, field.value, clampNormalCaret(field.value, result.to));
}

function applyInsert(
  field: TextField,
  idle: VimState,
  command: Extract<NormalCommand, { readonly kind: 'insert' }>,
): TextField {
  const caret = pickInsertCaret(field, command.at);

  return startInsert(field, idle, { value: field.value, caret, start: caret }, command);
}

function pickInsertCaret(field: TextField, at: 'caret' | 'after' | 'start' | 'end'): number {
  return match(at)
    .with('caret', () => field.caret)
    .with('after', () => (field.value === '' ? 0 : getCharAfter(field.value, field.caret)))
    .with('start', () => {
      const first = getFirstNonBlank(field.value);

      return isBlankAt(field.value, first) ? field.value.length : first;
    })
    .with('end', () => field.value.length)
    .exhaustive();
}

// Runs the last change again, with the text its insert visit typed, as one undo step. A count on
// the `.` takes the place of the change's own count.
function applyRepeat(
  field: TextField,
  idle: VimState,
  command: Extract<NormalCommand, { readonly kind: 'repeat' }>,
): TextField {
  const last = idle.lastChange;

  if (last === null) {
    return settleField(field, idle, field.value, field.caret);
  }

  const started = applyNormalCommand(
    { ...field, vim: idle },
    replaceCount(last.command, command.count),
  );

  const vim = started.vim;

  if (vim?.mode !== 'insert') {
    return started;
  }

  const before = started.value.slice(0, started.caret);
  const after = started.value.slice(started.caret);
  const visit = vim.visit === null ? null : { ...vim.visit, typed: last.typed };

  return leaveInsertMode({
    ...started,
    value: before + last.typed + after,
    caret: started.caret + last.typed.length,
    vim: { ...vim, visit },
  });
}

function replaceCount(command: NormalCommand, count: number | null): NormalCommand {
  if (count === null) {
    return command;
  }

  return match(command)
    .with(
      { kind: 'operate' },
      { kind: 'replace' },
      { kind: 'toggle-case' },
      { kind: 'paste' },
      { kind: 'insert' },
      (counted) => ({ ...counted, count }),
    )
    .otherwise(() => command);
}
