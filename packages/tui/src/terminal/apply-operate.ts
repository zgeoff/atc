import { match } from 'ts-pattern';
import { commitChange } from './commit-change';
import { findTextObject } from './find-text-object';
import { clampNormalCaret } from './get-char-before';
import { isBlankAt } from './get-char-class';
import { getWordEnd } from './get-word-next';
import type { NormalCommand } from './normal-command';
import { resolveMotion, toMotionRange } from './resolve-motion';
import { settleField } from './settle-field';
import { startInsert } from './start-insert';
import type { LastFind, TextField, VimState } from './text-field';
import type { TextRange } from './types';

type OperateCommand = Extract<NormalCommand, { readonly kind: 'operate' }>;

// Runs `d`, `c` or `y` on the stretch of text its target names.
export function applyOperate(field: TextField, idle: VimState, command: OperateCommand): TextField {
  const picked = pickOperateRange(field, idle, command);
  const value = field.value;

  // A change on an empty field still opens an insert visit, as `s` does in vim.
  const emptyChange = command.operator === 'c' && value === '' ? { start: 0, end: 0 } : null;
  const range = picked.range ?? emptyChange;

  const base: VimState =
    picked.lastFind === idle.lastFind ? idle : { ...idle, lastFind: picked.lastFind };

  if (range === null) {
    return settleField(field, base, value, field.caret);
  }

  const text = value.slice(range.start, range.end);
  const remaining = value.slice(0, range.start) + value.slice(range.end);
  const withRegister: VimState = text === '' ? base : { ...base, register: text };

  return match(command.operator)
    .with('y', () => {
      const moved =
        command.target.kind === 'line' ? field.caret : clampNormalCaret(value, range.start);

      return settleField(field, withRegister, value, moved);
    })
    .with('d', () => {
      const caret = clampNormalCaret(remaining, range.start);

      return commitChange(
        field,
        withRegister,
        { value: remaining, caret, start: range.start },
        command,
      );
    })
    .with('c', () =>
      startInsert(
        field,
        withRegister,
        { value: remaining, caret: range.start, start: range.start },
        command,
      ),
    )
    .exhaustive();
}

function pickOperateRange(
  field: TextField,
  idle: VimState,
  command: OperateCommand,
): { readonly range: TextRange | null; readonly lastFind: LastFind | null } {
  const value = field.value;
  const caret = field.caret;
  const target = command.target;

  if (target.kind === 'line') {
    return { range: { start: 0, end: value.length }, lastFind: idle.lastFind };
  }

  if (target.kind === 'object') {
    return {
      range: findTextObject(value, caret, target.textObject, command.count),
      lastFind: idle.lastFind,
    };
  }

  const motion = target.motion;

  // `cw` changes to the end of the word, where `dw` takes the space after it too.
  if (command.operator === 'c' && motion.kind === 'word-next' && !isBlankAt(value, caret)) {
    const to = getWordEnd(value, caret, { big: motion.big, count: command.count, stayAtEnd: true });
    const result = { to, inclusive: true, find: null };

    return { range: toMotionRange(value, caret, result), lastFind: idle.lastFind };
  }

  const result = resolveMotion(value, caret, motion, {
    count: command.count,
    lastFind: idle.lastFind,
    forOperator: true,
  });

  if (result === null) {
    return { range: null, lastFind: idle.lastFind };
  }

  return {
    range: toMotionRange(value, caret, result),
    lastFind: result.find ?? idle.lastFind,
  };
}
