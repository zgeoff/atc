import { getCharAfter, getCharBefore } from './get-char-before';

// 0 is whitespace, 1 a word character, 2 other punctuation. A big word has no class 2.
export type CharClass = 0 | 1 | 2;

export function getCharClass(value: string, index: number, big: boolean): CharClass {
  const character = String.fromCodePoint(value.codePointAt(index) ?? 0x20);

  if (/\s/u.test(character)) {
    return 0;
  }

  return big || /[\p{L}\p{N}_]/u.test(character) ? 1 : 2;
}

export function isBlankAt(value: string, index: number): boolean {
  return index >= value.length || getCharClass(value, index, true) === 0;
}

// The index where the run of characters of one class that starts at `from` ends.
export function skipClass(value: string, from: number, big: boolean, cls: CharClass): number {
  let index = from;

  while (index < value.length && getCharClass(value, index, big) === cls) {
    index = getCharAfter(value, index);
  }

  return index;
}

export function skipClassBack(value: string, from: number, big: boolean, cls: CharClass): number {
  let index = from;

  while (index > 0 && getCharClass(value, getCharBefore(value, index), big) === cls) {
    index = getCharBefore(value, index);
  }

  return index;
}
