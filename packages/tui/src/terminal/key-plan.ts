import type { NormalCommand } from './normal-command';
import type { TextField } from './text-field';

// One key press, named. A keymap reads these and never sees bytes.
export type Key =
  | {
      readonly name:
        | 'esc'
        | 'leader'
        | 'enter'
        | 'backspace'
        | 'ctrl-u'
        | 'ctrl-w'
        | 'ctrl-r'
        | 'ctrl-d'
        | 'left'
        | 'right'
        | 'up'
        | 'down'
        | 'word-left'
        | 'word-right'
        | 'other';
    }
  | { readonly name: 'text'; readonly text: string };

// A change to a field that a keymap names. Both keymaps draw on this one set.
export type TextAction =
  | { readonly type: 'insert'; readonly text: string }
  | { readonly type: 'delete-char-before' }
  | { readonly type: 'delete-word-before' }
  | { readonly type: 'clear' }
  | { readonly type: 'caret-char-left' }
  | { readonly type: 'caret-char-right' }
  | { readonly type: 'caret-word-left' }
  | { readonly type: 'caret-word-right' }
  | { readonly type: 'enter-normal' }
  | { readonly type: 'set-pending'; readonly pending: readonly string[] }
  | { readonly type: 'normal'; readonly command: NormalCommand };

// What a key asks of the screen that owns the field, rather than of the field.
export type OuterEdit =
  | { readonly kind: 'none' }
  | { readonly kind: 'submit'; readonly value: string }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'leader' }
  | { readonly kind: 'move'; readonly delta: number }
  | {
      readonly kind: 'jump';
      readonly to: 'first' | 'last' | 'page-down' | 'page-up';

      // the field with the keys that led to the jump used up
      readonly field: TextField;
    };

export type KeyPlan = OuterEdit | { readonly kind: 'action'; readonly action: TextAction };

export interface KeyPlanOptions {
  // true on a screen with a list, which takes up and down, and in the vim keymap the list keys
  readonly moves: boolean;
}
