import { match } from 'ts-pattern';
import type { Key, KeyPlan, KeyPlanOptions } from './key-plan';
import { isAwaitingChar, parseNormalKeys } from './parse-normal-keys';
import { planStandardKey } from './plan-standard-key';
import { readVimState } from './read-vim-state';
import type { TextField } from './text-field';

const IDLE: KeyPlan = { kind: 'none' };

// The vim keys. A field in insert mode takes the standard keys, except that Esc leaves for normal
// mode. A field in normal mode reads its keys as commands.
export function planVimKey(key: Key, field: TextField, opts: Readonly<KeyPlanOptions>): KeyPlan {
  if (field.vim?.mode !== 'normal') {
    return key.name === 'esc'
      ? { kind: 'action', action: { type: 'enter-normal' } }
      : planStandardKey(key, field.value, opts);
  }

  const pending = readVimState(field).pending;
  const down: KeyPlan = opts.moves ? { kind: 'move', delta: 1 } : IDLE;
  const up: KeyPlan = opts.moves ? { kind: 'move', delta: -1 } : IDLE;

  return match(key)
    .with({ name: 'leader' }, () => ({ kind: 'leader' }) as const)
    .with({ name: 'enter' }, () => ({ kind: 'submit', value: field.value }) as const)
    .with({ name: 'esc' }, () =>
      pending.length === 0 ? ({ kind: 'cancel' } as const) : planClearPending(),
    )
    .with({ name: 'left' }, () => planArrowKey('h', field, opts))
    .with({ name: 'right' }, () => planArrowKey('l', field, opts))
    .with({ name: 'down' }, () => (pending.length > 0 ? planClearPending() : down))
    .with({ name: 'up' }, () => (pending.length > 0 ? planClearPending() : up))
    .with({ name: 'ctrl-r' }, () => planRedo(field))
    .with({ name: 'ctrl-d' }, () => planPage(field, opts, 'page-down'))
    .with({ name: 'ctrl-u' }, () => planPage(field, opts, 'page-up'))
    .with({ name: 'text' }, (typed) => planCommandKey(typed.text, field, opts))
    .with(
      { name: 'backspace' },
      { name: 'ctrl-w' },
      { name: 'word-left' },
      { name: 'word-right' },
      { name: 'other' },
      () => (pending.length > 0 ? planClearPending() : IDLE),
    )
    .exhaustive();
}

function planClearPending(): KeyPlan {
  return { kind: 'action', action: { type: 'set-pending', pending: [] } };
}

// An arrow key moves like `h` or `l`, but it cannot stand for the character that `r` or `f` wait for.
function planArrowKey(text: string, field: TextField, opts: Readonly<KeyPlanOptions>): KeyPlan {
  return isAwaitingChar(readVimState(field).pending)
    ? planClearPending()
    : planCommandKey(text, field, opts);
}

function planCommandKey(text: string, field: TextField, opts: Readonly<KeyPlanOptions>): KeyPlan {
  const pending = readVimState(field).pending;
  const keys = [...pending, text];
  const parsed = parseNormalKeys(keys, opts.moves);
  const clear = pending.length === 0 ? IDLE : planClearPending();

  return match(parsed)
    .with({ kind: 'more' }, () => ({
      kind: 'action' as const,
      action: { type: 'set-pending' as const, pending: keys },
    }))
    .with({ kind: 'invalid' }, () => clear)
    .with({ kind: 'list-move' }, (list) => ({
      kind: 'move' as const,
      delta: list.delta,
    }))
    .with({ kind: 'list-jump' }, (list) => ({
      kind: 'jump' as const,
      to: list.to,
      field: { ...field, vim: { ...readVimState(field), pending: [] } },
    }))
    .with({ kind: 'command' }, (command) => ({
      kind: 'action' as const,
      action: { type: 'normal' as const, command: command.command },
    }))
    .exhaustive();
}

// Ctrl-R redoes only after a change was undone. Otherwise it stays free for a screen that binds it.
function planRedo(field: TextField): KeyPlan {
  const vim = readVimState(field);
  const typedCount = vim.pending.join('');

  if (vim.pending.length > 0 && !/^[0-9]+$/u.test(typedCount)) {
    return planClearPending();
  }

  if (vim.pending.length === 0 && vim.redo.length === 0) {
    return IDLE;
  }

  const count = Math.max(1, Math.min(Number(typedCount), 1000));

  return { kind: 'action', action: { type: 'normal', command: { kind: 'redo', count } } };
}

function planPage(
  field: TextField,
  opts: Readonly<KeyPlanOptions>,
  to: 'page-down' | 'page-up',
): KeyPlan {
  if (readVimState(field).pending.length > 0) {
    return planClearPending();
  }

  return opts.moves ? { kind: 'jump', to, field } : IDLE;
}
