import { match } from 'ts-pattern';
import { getCharAfter, getCharBefore, getLastCharStart } from './get-char-before';
import { getFirstNonBlank, getWordBack, getWordEnd, getWordNext } from './get-word-next';
import type { Motion } from './normal-command';
import type { LastFind } from './text-field';
import type { MotionResult, TextRange } from './types';

interface MotionRequest {
  readonly count: number;
  readonly lastFind: LastFind | null;

  // An operator may take a motion past the last character, which a plain motion may not.
  readonly forOperator: boolean;
}

// Where a motion takes the caret. A null result means the motion fails, and an operator waiting
// on it does nothing.
export function resolveMotion(
  value: string,
  caret: number,
  motion: Motion,
  request: MotionRequest,
): MotionResult | null {
  if (value === '') {
    return null;
  }

  const last = getLastCharStart(value);
  const count = request.count;

  return match(motion)
    .with({ kind: 'char-left' }, () => {
      let to = caret;

      for (let step = 0; step < count && to > 0; step += 1) {
        to = getCharBefore(value, to);
      }

      return to === caret ? null : buildResult(to, false);
    })
    .with({ kind: 'char-right' }, () => {
      const limit = request.forOperator ? value.length : last;
      let to = caret;

      for (let step = 0; step < count && to < limit; step += 1) {
        to = getCharAfter(value, to);
      }

      return to === caret && request.forOperator ? null : buildResult(to, false);
    })
    .with({ kind: 'word-next' }, (word) => {
      const to = getWordNext(value, caret, word.big, count);
      const landed = request.forOperator ? to : Math.min(to, last);

      return buildResult(landed, false);
    })
    .with({ kind: 'word-back' }, (word) => {
      const to = getWordBack(value, caret, word.big, count);

      return to === caret ? null : buildResult(to, false);
    })
    .with({ kind: 'word-end' }, (word) =>
      buildResult(getWordEnd(value, caret, { big: word.big, count, stayAtEnd: false }), true),
    )
    .with({ kind: 'line-start' }, () =>
      request.forOperator && caret === 0 ? null : buildResult(0, false),
    )
    .with({ kind: 'first-nonblank' }, () => buildResult(getFirstNonBlank(value), false))
    .with({ kind: 'line-end' }, () => buildResult(last, true))
    .with({ kind: 'find' }, (find) => {
      const typed: LastFind = { find: find.find, char: find.char };
      const target = findCharTarget(value, caret, typed, { count, skipAdjacent: false });

      return target === null ? null : { ...target, find: typed };
    })
    .with({ kind: 'find-repeat' }, (repeat) => {
      if (request.lastFind === null) {
        return null;
      }

      const find = repeat.reverse ? flipFind(request.lastFind.find) : request.lastFind.find;
      const repeated: LastFind = { find, char: request.lastFind.char };

      return findCharTarget(value, caret, repeated, { count, skipAdjacent: true });
    })
    .exhaustive();
}

// The stretch of text an operator takes from the caret to where its motion lands.
export function toMotionRange(value: string, caret: number, result: MotionResult): TextRange {
  if (result.to >= caret) {
    return {
      start: caret,
      end: result.inclusive ? getCharAfter(value, result.to) : result.to,
    };
  }

  return { start: result.to, end: caret };
}

function buildResult(to: number, inclusive: boolean): MotionResult {
  return { to, inclusive, find: null };
}

// Where a find motion lands, or null when the count-th occurrence is missing. A repeated `t` or `T`
// skips the character beside the caret, so `;` keeps moving.
function findCharTarget(
  value: string,
  caret: number,
  find: LastFind,
  request: Readonly<{ count: number; skipAdjacent: boolean }>,
): MotionResult | null {
  const indices = listCharIndices(value, find.char);
  const nextToCaret = getCharAfter(value, caret);
  const prevToCaret = getCharBefore(value, caret);

  const after = indices.filter(
    (index) =>
      index > caret && !(request.skipAdjacent && find.find === 't' && index === nextToCaret),
  );

  const before = indices
    .filter(
      (index) =>
        index < caret && !(request.skipAdjacent && find.find === 'T' && index === prevToCaret),
    )
    .toReversed();

  const found = find.find === 'f' || find.find === 't' ? after : before;
  const index = found[request.count - 1];

  if (index === undefined) {
    return null;
  }

  return match(find.find)
    .with('f', () => buildResult(index, true))
    .with('t', () => buildResult(getCharBefore(value, index), true))
    .with('F', () => buildResult(index, false))
    .with('T', () => buildResult(getCharAfter(value, index), false))
    .exhaustive();
}

function listCharIndices(value: string, char: string): number[] {
  const indices: number[] = [];
  let index = 0;

  while (index < value.length) {
    if (value.startsWith(char, index)) {
      indices.push(index);
    }

    index = getCharAfter(value, index);
  }

  return indices;
}

function flipFind(find: LastFind['find']): LastFind['find'] {
  return match(find)
    .with('f', () => 'F' as const)
    .with('F', () => 'f' as const)
    .with('t', () => 'T' as const)
    .with('T', () => 't' as const)
    .exhaustive();
}
