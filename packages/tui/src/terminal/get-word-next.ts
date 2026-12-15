import { getCharAfter, getCharBefore, getLastCharStart } from './get-char-before';
import { getCharClass, skipClass, skipClassBack } from './get-char-class';

// Vim's word classes: letters, digits and underscore form a word, other punctuation forms a word
// of its own, and a big word runs to the next whitespace.
export function getWordNext(value: string, from: number, big: boolean, count: number): number {
  let index = from;

  for (let step = 0; step < count && index < value.length; step += 1) {
    const cls = getCharClass(value, index, big);

    if (cls !== 0) {
      index = skipClass(value, index, big, cls);
    }

    index = skipClass(value, index, big, 0);
  }

  return index;
}

export function getWordBack(value: string, from: number, big: boolean, count: number): number {
  let index = from;

  for (let step = 0; step < count && index > 0; step += 1) {
    index = skipClassBack(value, index, big, 0);

    if (index > 0) {
      const cls = getCharClass(value, getCharBefore(value, index), big);

      index = skipClassBack(value, index, big, cls);
    }
  }

  return index;
}

// The last character of the count-th word end at or after the caret. With `stayAtEnd`, a caret
// already on a word's last character counts as the first end, as `cw` needs.
export function getWordEnd(
  value: string,
  from: number,
  request: Readonly<{ big: boolean; count: number; stayAtEnd: boolean }>,
): number {
  let index = from;

  for (let step = 0; step < request.count; step += 1) {
    if (!(request.stayAtEnd && step === 0 && isWordEndAt(value, index, request.big))) {
      index = skipClass(value, getCharAfter(value, index), request.big, 0);

      if (index >= value.length) {
        return getLastCharStart(value);
      }
    }

    const cls = getCharClass(value, index, request.big);

    index = getCharBefore(value, skipClass(value, index, request.big, cls));
  }

  return index;
}

export function getFirstNonBlank(value: string): number {
  const index = skipClass(value, 0, true, 0);

  return index >= value.length ? getLastCharStart(value) : index;
}

function isWordEndAt(value: string, index: number, big: boolean): boolean {
  const cls = getCharClass(value, index, big);
  const next = getCharAfter(value, index);

  return cls !== 0 && (next >= value.length || getCharClass(value, next, big) !== cls);
}
