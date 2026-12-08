import { splitKeys } from './split-keys';

export const KEY = {
  tab: 0x09,
  ctrlC: 0x03,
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

// The legacy back-tab, and the forms a terminal sends under the kitty keyboard flags and under
// modifyOtherKeys, which a wrangled session can leave on.
const SHIFT_TAB_KEYS = new Set(['\u001B[Z', '\u001B[9;2u', '\u001B[27;2;9~']);

export function isShiftTab(buf: Buffer): boolean {
  return SHIFT_TAB_KEYS.has(buf.toString());
}

// What a terminal sends for Option or Alt with an arrow: xterm's Alt form, the Meta form some iTerm2
// profiles send, and the readline word keys that Terminal.app sends.
const WORD_LEFT_KEYS = new Set(['\u001B[1;3D', '\u001B[1;9D', '\u001Bb']);
const WORD_RIGHT_KEYS = new Set(['\u001B[1;3C', '\u001B[1;9C', '\u001Bf']);
const CHAR_LEFT_KEYS = new Set(['\u001B[D', '\u001BOD']);
const CHAR_RIGHT_KEYS = new Set(['\u001B[C', '\u001BOC']);

export interface TextEditOptions {
  readonly isLeaderKey: (buf: Buffer) => boolean;

  readonly moves: boolean;
}

// The text a field holds and where its caret sits, as a UTF-16 index into the text.
export interface TextField {
  readonly value: string;
  readonly caret: number;
}

export type TextEdit =
  | { readonly kind: 'none' }
  | { readonly kind: 'submit'; readonly value: string }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'leader' }
  | { readonly kind: 'move'; readonly delta: 1 | -1 }
  | { readonly kind: 'input'; readonly value: string; readonly caret: number };

// The caret a screen keeps beside its text. It holds the text it was set for, so a screen that
// replaces the text elsewhere puts the caret back at the end without resetting it.
export interface TextCaret {
  readonly input: string;
  readonly at: number;
}

export function readTextField(input: string, caret: TextCaret | null): TextField {
  if (caret === null || caret.input !== input) {
    return { value: input, caret: input.length };
  }

  return { value: input, caret: Math.min(Math.max(caret.at, 0), input.length) };
}

export function planTextEdit(
  buf: Buffer,
  field: TextField,
  opts: Readonly<TextEditOptions>,
): TextEdit {
  // Pasted text and keys typed fast arrive as one buffer: apply it key by key so a trailing
  // newline still submits.
  let current = field;

  for (const key of splitKeys(buf)) {
    const edit = planKeyEdit(key, current, opts);

    if (edit.kind === 'input') {
      current = edit;
      continue;
    }

    if (edit.kind !== 'none') {
      return edit;
    }
  }

  if (current.value === field.value && current.caret === field.caret) {
    return { kind: 'none' };
  }

  return { kind: 'input', value: current.value, caret: current.caret };
}

function planKeyEdit(buf: Buffer, field: TextField, opts: Readonly<TextEditOptions>): TextEdit {
  const value = field.value;
  const caret = field.caret;

  if (buf[0] === KEY.esc && buf.length === 1) {
    return { kind: 'cancel' };
  }

  if (opts.isLeaderKey(buf)) {
    return { kind: 'leader' };
  }

  if (buf[0] === KEY.enter) {
    return { kind: 'submit', value };
  }

  if (buf[0] === KEY.backspace) {
    const start = getCharBefore(value, caret);

    return { kind: 'input', value: value.slice(0, start) + value.slice(caret), caret: start };
  }

  if (buf[0] === KEY.ctrlU) {
    return { kind: 'input', value: '', caret: 0 };
  }

  if (buf[0] === KEY.ctrlW) {
    const start = getWordBefore(value, caret);

    return { kind: 'input', value: value.slice(0, start) + value.slice(caret), caret: start };
  }

  const key = buf.toString();

  if (WORD_LEFT_KEYS.has(key)) {
    return { kind: 'input', value, caret: getWordBefore(value, caret) };
  }

  if (WORD_RIGHT_KEYS.has(key)) {
    return { kind: 'input', value, caret: getWordAfter(value, caret) };
  }

  if (CHAR_LEFT_KEYS.has(key)) {
    return { kind: 'input', value, caret: getCharBefore(value, caret) };
  }

  if (CHAR_RIGHT_KEYS.has(key)) {
    return { kind: 'input', value, caret: getCharAfter(value, caret) };
  }

  if (opts.moves) {
    if (isDown(buf)) {
      return { kind: 'move', delta: 1 };
    }

    if (isUp(buf)) {
      return { kind: 'move', delta: -1 };
    }
  }

  if (!isPrintable(key)) {
    return { kind: 'none' };
  }

  return {
    kind: 'input',
    value: value.slice(0, caret) + key + value.slice(caret),
    caret: caret + key.length,
  };
}

function isPrintable(text: string): boolean {
  for (const character of text) {
    if (character < ' ' || character === '\u007F') {
      return false;
    }
  }

  return true;
}

// A word is a run of characters other than whitespace, as readline's ctrl-w reads it, so a path
// or a URL goes in one step.
function getWordBefore(value: string, caret: number): number {
  let index = caret;

  while (index > 0 && isSpace(value[index - 1])) {
    index -= 1;
  }

  while (index > 0 && !isSpace(value[index - 1])) {
    index -= 1;
  }

  return index;
}

function getWordAfter(value: string, caret: number): number {
  let index = caret;

  while (index < value.length && isSpace(value[index])) {
    index += 1;
  }

  while (index < value.length && !isSpace(value[index])) {
    index += 1;
  }

  return index;
}

function isSpace(character: string | undefined): boolean {
  return character !== undefined && /\s/u.test(character);
}

// Steps over a whole character outside the BMP, which takes two UTF-16 units, so the caret never
// splits it.
function getCharBefore(value: string, caret: number): number {
  if (caret <= 0) {
    return 0;
  }

  return caret >= 2 && (value.codePointAt(caret - 2) ?? 0) > 0xff_ff ? caret - 2 : caret - 1;
}

function getCharAfter(value: string, caret: number): number {
  if (caret >= value.length) {
    return value.length;
  }

  return (value.codePointAt(caret) ?? 0) > 0xff_ff ? caret + 2 : caret + 1;
}
