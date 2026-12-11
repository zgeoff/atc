// Steps over a whole character outside the BMP, which takes two UTF-16 units, so the caret never
// splits it.
export function getCharBefore(value: string, caret: number): number {
  if (caret <= 0) {
    return 0;
  }

  return caret >= 2 && (value.codePointAt(caret - 2) ?? 0) > 0xff_ff ? caret - 2 : caret - 1;
}

export function getCharAfter(value: string, caret: number): number {
  if (caret >= value.length) {
    return value.length;
  }

  return (value.codePointAt(caret) ?? 0) > 0xff_ff ? caret + 2 : caret + 1;
}

// The index of the last character, which a normal-mode caret never passes.
export function getLastCharStart(value: string): number {
  return getCharBefore(value, value.length);
}

// A normal-mode caret rests on a character, so it stops at the last one.
export function clampNormalCaret(value: string, caret: number): number {
  const last = getLastCharStart(value);

  if (caret >= last) {
    return last;
  }

  return caret > 0 && isLowSurrogate(value.codePointAt(caret) ?? 0)
    ? caret - 1
    : Math.max(0, caret);
}

// A slash ends a word as whitespace does, as fish's ctrl-w reads a path, because most of what the
// picker takes is a path, and readline's whitespace-only word would make the whole path one word.
export function getWordBefore(value: string, caret: number): number {
  let index = caret;

  while (index > 0 && isWordBreak(value[index - 1])) {
    index -= 1;
  }

  while (index > 0 && !isWordBreak(value[index - 1])) {
    index -= 1;
  }

  return index;
}

export function getWordAfter(value: string, caret: number): number {
  let index = caret;

  while (index < value.length && isWordBreak(value[index])) {
    index += 1;
  }

  while (index < value.length && !isWordBreak(value[index])) {
    index += 1;
  }

  return index;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc_00 && code <= 0xdf_ff;
}

function isWordBreak(character: string | undefined): boolean {
  return character !== undefined && /[\s/]/u.test(character);
}
