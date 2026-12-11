import { match } from 'ts-pattern';
import { getCharClass, skipClass, skipClassBack } from './get-char-class';
import type { TextObject } from './normal-command';
import type { TextRange } from './types';

// The stretch a text object names around the caret, or null when there is none.
export function findTextObject(
  value: string,
  caret: number,
  textObject: TextObject,
): TextRange | null {
  if (value === '') {
    return null;
  }

  return match(textObject.object)
    .with('word', () => findWordObject(value, caret, false, textObject.around))
    .with('WORD', () => findWordObject(value, caret, true, textObject.around))
    .with('"', () => findQuoteObject(value, caret, '"', textObject.around))
    .with("'", () => findQuoteObject(value, caret, "'", textObject.around))
    .exhaustive();
}

function findWordObject(
  value: string,
  caret: number,
  big: boolean,
  around: boolean,
): TextRange | null {
  if (caret >= value.length) {
    return null;
  }

  const cls = getCharClass(value, caret, big);
  const start = skipClassBack(value, caret, big, cls);
  const end = skipClass(value, caret, big, cls);

  if (!around) {
    return { start, end };
  }

  if (cls === 0) {
    const next = end < value.length ? getCharClass(value, end, big) : null;

    return { start, end: next === null ? end : skipClass(value, end, big, next) };
  }

  const trailing = skipClass(value, end, big, 0);

  if (trailing > end) {
    return { start, end: trailing };
  }

  return { start: skipClassBack(value, start, big, 0), end };
}

// Quotes pair up from the start of the text, and a backslash escapes the one after it. The caret
// picks the first pair that ends at or after it.
function findQuoteObject(
  value: string,
  caret: number,
  quote: string,
  around: boolean,
): TextRange | null {
  const quotes: number[] = [];

  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === '\\') {
      index += 1;
    } else if (value[index] === quote) {
      quotes.push(index);
    }
  }

  for (let pair = 0; pair + 1 < quotes.length; pair += 2) {
    const open = quotes[pair] ?? 0;
    const close = quotes[pair + 1] ?? 0;

    if (close >= caret) {
      return around ? widenQuoteRange(value, open, close) : { start: open + 1, end: close };
    }
  }

  return null;
}

// An object around quotes takes the space after them, or the space before when none follows.
function widenQuoteRange(value: string, open: number, close: number): TextRange {
  const trailing = skipClass(value, close + 1, true, 0);

  return trailing > close + 1
    ? { start: open, end: trailing }
    : { start: skipClassBack(value, open, true, 0), end: close + 1 };
}
