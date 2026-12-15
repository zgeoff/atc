import type { Keymap } from '@atc/config';
import { applyTextAction, applyVimAction } from './apply-text-action';
import { clampNormalCaret } from './get-char-before';
import type { Key, OuterEdit } from './key-plan';
import { planInputScroll } from './plan-input-scroll';
import { planStandardKey } from './plan-standard-key';
import { planVimKey } from './plan-vim-key';
import { pushSnapshot } from './push-snapshot';
import { splitKeys } from './split-keys';
import type { TextField } from './text-field';

export const KEY = {
  tab: 0x09,
  ctrlC: 0x03,
  ctrlD: 0x04,
  ctrlR: 0x12,
  ctrlU: 0x15,
  ctrlW: 0x17,
  esc: 0x1b,
  enter: 0x0d,
  backspace: 0x7f,
  y: 0x79,
} as const;

export function isUp(buf: Buffer): boolean {
  return buf.toString() === '\u001B[A' || buf.toString() === '\u001BOA';
}

export function isDown(buf: Buffer): boolean {
  return buf.toString() === '\u001B[B' || buf.toString() === '\u001BOB';
}

// What a terminal sends for Option or Alt with an arrow: xterm's Alt form, the Meta form some iTerm2
// profiles send, and the readline word keys that Terminal.app sends.
const WORD_LEFT_KEYS = new Set(['\u001B[1;3D', '\u001B[1;9D', '\u001Bb']);
const WORD_RIGHT_KEYS = new Set(['\u001B[1;3C', '\u001B[1;9C', '\u001Bf']);
const CHAR_LEFT_KEYS = new Set(['\u001B[D', '\u001BOD']);
const CHAR_RIGHT_KEYS = new Set(['\u001B[C', '\u001BOC']);

export interface TextEditOptions {
  readonly isLeaderKey: (buf: Buffer) => boolean;

  // which keys the field reads: the readline keys, or vim's insert and normal modes
  readonly keymap: Keymap;

  readonly moves: boolean;
  readonly width: number;
}

export type TextEdit = OuterEdit | ({ readonly kind: 'input' } & TextField);

// A scroll past the end shows the tail, so a filled value opens with its end in view.
export function buildTextField(value: string): TextField {
  return { value, caret: value.length, scroll: value.length };
}

// The field of an input edit, without its kind.
export function toTextField(edit: Extract<TextEdit, { readonly kind: 'input' }>): TextField {
  const field: TextField = { value: edit.value, caret: edit.caret, scroll: edit.scroll };

  return edit.vim === undefined ? field : { ...field, vim: edit.vim };
}

export function planTextEdit(
  buf: Buffer,
  field: TextField,
  opts: Readonly<TextEditOptions>,
): TextEdit {
  // Pasted text and keys typed fast arrive as one buffer: apply it key by key, so a trailing
  // newline still submits and the view scrolls as if each key came alone. The scroll starts from
  // the window the box drew, which a resize may have moved.
  const drawn = planInputScroll(field.value, field.caret, field.scroll, opts.width);
  const start: TextField = { ...field, scroll: drawn };
  let current = start;
  const raws = opts.keymap === 'vim' ? splitVimKeys(buf) : splitKeys(buf);

  for (const raw of raws) {
    const key = readKey(raw, opts.isLeaderKey);

    const plan =
      opts.keymap === 'vim'
        ? planVimKey(key, current, opts)
        : planStandardKey(key, current.value, opts);

    if (plan.kind === 'action') {
      const next =
        opts.keymap === 'vim'
          ? applyVimAction(current, plan.action)
          : applyTextAction(current, plan.action);

      if (next !== current) {
        current = {
          ...next,
          scroll: planInputScroll(next.value, next.caret, current.scroll, opts.width),
        };
      }

      continue;
    }

    if (plan.kind !== 'none') {
      return plan;
    }
  }

  if (
    current.value === start.value &&
    current.caret === start.caret &&
    current.scroll === drawn &&
    current.vim === start.vim
  ) {
    return { kind: 'none' };
  }

  return { kind: 'input', ...current };
}

// The key presses of a chunk as the vim keymap reads them.
export function splitVimKeys(buf: Buffer): Buffer[] {
  return splitKeys(buf).flatMap((raw) => splitEscape(raw));
}

// Esc and the keys after it can arrive in one chunk, which a terminal sends for Alt with a letter.
// Under vim, Esc leaves insert mode, so a printable character after it is its own key. The
// readline word keys stay one key.
function splitEscape(raw: Buffer): Buffer[] {
  const [, second] = raw;

  if (
    raw[0] !== KEY.esc ||
    second === undefined ||
    second < 0x20 ||
    second === 0x7f ||
    second === 0x5b ||
    second === 0x4f ||
    second === 0x5d ||
    second === 0x50 ||
    second === 0x5f ||
    WORD_LEFT_KEYS.has(raw.toString()) ||
    WORD_RIGHT_KEYS.has(raw.toString())
  ) {
    return [raw];
  }

  return [raw.subarray(0, 1), raw.subarray(1)];
}

// The field for text that replaces the whole value, as a completion does. A vim field keeps its
// mode, register and history, and a normal-mode field takes the change as an undo step.
export function replaceTextField(field: TextField, value: string): TextField {
  const fresh = buildTextField(value);
  const vim = field.vim;

  if (vim === undefined) {
    return fresh;
  }

  if (vim.mode === 'insert') {
    const visit = vim.visit === null ? null : { ...vim.visit, typed: '' };

    return { ...fresh, vim: { ...vim, pending: [], visit } };
  }

  return {
    ...fresh,
    caret: clampNormalCaret(value, value.length),
    vim: {
      ...vim,
      pending: [],
      undo: pushSnapshot(vim.undo, { value: field.value, caret: field.caret }),
      redo: [],
    },
  };
}

function readKey(buf: Buffer, isLeaderKey: (buf: Buffer) => boolean): Key {
  const [first] = buf;

  if (first === KEY.esc && buf.length === 1) {
    return { name: 'esc' };
  }

  if (isLeaderKey(buf)) {
    return { name: 'leader' };
  }

  if (first === KEY.enter) {
    return { name: 'enter' };
  }

  if (first === KEY.backspace) {
    return { name: 'backspace' };
  }

  if (first === KEY.ctrlU) {
    return { name: 'ctrl-u' };
  }

  if (first === KEY.ctrlW) {
    return { name: 'ctrl-w' };
  }

  const text = buf.toString();

  if (WORD_LEFT_KEYS.has(text)) {
    return { name: 'word-left' };
  }

  if (WORD_RIGHT_KEYS.has(text)) {
    return { name: 'word-right' };
  }

  if (CHAR_LEFT_KEYS.has(text)) {
    return { name: 'left' };
  }

  if (CHAR_RIGHT_KEYS.has(text)) {
    return { name: 'right' };
  }

  if (isDown(buf)) {
    return { name: 'down' };
  }

  if (isUp(buf)) {
    return { name: 'up' };
  }

  if (isPrintable(text)) {
    return { name: 'text', text };
  }

  if (first === KEY.ctrlR && buf.length === 1) {
    return { name: 'ctrl-r' };
  }

  return first === KEY.ctrlD && buf.length === 1 ? { name: 'ctrl-d' } : { name: 'other' };
}

function isPrintable(text: string): boolean {
  for (const character of text) {
    if (character < ' ' || character === '\u007F') {
      return false;
    }
  }

  return true;
}
