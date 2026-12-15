import { match } from 'ts-pattern';
import type { Key, KeyPlan, KeyPlanOptions, TextAction } from './key-plan';

// The readline keys: every key a field takes without modes.
export function planStandardKey(key: Key, value: string, opts: Readonly<KeyPlanOptions>): KeyPlan {
  const down: KeyPlan = opts.moves ? { kind: 'move', delta: 1 } : { kind: 'none' };
  const up: KeyPlan = opts.moves ? { kind: 'move', delta: -1 } : { kind: 'none' };

  return match(key)
    .with({ name: 'esc' }, () => ({ kind: 'cancel' }) as const)
    .with({ name: 'leader' }, () => ({ kind: 'leader' }) as const)
    .with({ name: 'enter' }, () => ({ kind: 'submit', value }) as const)
    .with({ name: 'backspace' }, () => buildAction({ type: 'delete-char-before' }))
    .with({ name: 'ctrl-u' }, () => buildAction({ type: 'clear' }))
    .with({ name: 'ctrl-w' }, () => buildAction({ type: 'delete-word-before' }))
    .with({ name: 'word-left' }, () => buildAction({ type: 'caret-word-left' }))
    .with({ name: 'word-right' }, () => buildAction({ type: 'caret-word-right' }))
    .with({ name: 'left' }, () => buildAction({ type: 'caret-char-left' }))
    .with({ name: 'right' }, () => buildAction({ type: 'caret-char-right' }))
    .with({ name: 'down' }, () => down)
    .with({ name: 'up' }, () => up)
    .with({ name: 'text' }, (typed) => buildAction({ type: 'insert', text: typed.text }))
    .with(
      { name: 'ctrl-r' },
      { name: 'ctrl-d' },
      { name: 'other' },
      () => ({ kind: 'none' }) as const,
    )
    .exhaustive();
}

function buildAction(action: TextAction): KeyPlan {
  return { kind: 'action', action };
}
