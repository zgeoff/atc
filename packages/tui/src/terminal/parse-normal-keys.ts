import { match } from 'ts-pattern';
import type {
  FindKind,
  Motion,
  NormalCommand,
  Operator,
  OperatorTarget,
  TextObject,
} from './normal-command';

export type ParsedKeys =
  | { readonly kind: 'more' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'command'; readonly command: NormalCommand }
  | { readonly kind: 'list-move'; readonly delta: 1 | -1 }
  | { readonly kind: 'list-jump'; readonly to: 'first' | 'last' };

const MORE: ParsedKeys = { kind: 'more' };
const INVALID: ParsedKeys = { kind: 'invalid' };

const FIND_KEYS = new Set<string>(['f', 't', 'F', 'T']);

// Reads the keys typed so far in normal mode: a count, then a command, where an operator takes
// its own count and a motion or text object. `moves` is true on a picker step with a list, which
// takes the list keys.
export function parseNormalKeys(keys: readonly string[], moves: boolean): ParsedKeys {
  const counted = parseCount(keys, 0);
  const key = keys[counted.next];

  if (key === undefined) {
    return MORE;
  }

  const count = counted.count ?? 1;
  const hasCount = counted.count !== null;

  if (key === 'd' || key === 'c' || key === 'y') {
    return parseOperator(keys, counted.next, count);
  }

  if (FIND_KEYS.has(key)) {
    return parseFind(keys, counted.next, (find, char) => ({
      kind: 'command',
      command: { kind: 'motion', motion: { kind: 'find', find, char }, count },
    }));
  }

  const motion = pickMotion(key);

  if (motion !== null) {
    return { kind: 'command', command: { kind: 'motion', motion, count } };
  }

  return match(key)
    .with('x', () => buildOperate('d', { kind: 'motion', motion: { kind: 'char-right' } }, count))
    .with('X', () => buildOperate('d', { kind: 'motion', motion: { kind: 'char-left' } }, count))
    .with('s', () => buildOperate('c', { kind: 'motion', motion: { kind: 'char-right' } }, count))
    .with('S', () => buildOperate('c', { kind: 'line' }, count))
    .with('D', () => buildOperate('d', { kind: 'motion', motion: { kind: 'line-end' } }, 1))
    .with('C', () => buildOperate('c', { kind: 'motion', motion: { kind: 'line-end' } }, 1))
    .with('~', () => buildCommand({ kind: 'toggle-case', count }))
    .with('p', () => buildCommand({ kind: 'paste', before: false, count }))
    .with('P', () => buildCommand({ kind: 'paste', before: true, count }))
    .with('i', () => buildCommand({ kind: 'insert', at: 'caret', count }))
    .with('a', () => buildCommand({ kind: 'insert', at: 'after', count }))
    .with('I', () => buildCommand({ kind: 'insert', at: 'start', count }))
    .with('A', () => buildCommand({ kind: 'insert', at: 'end', count }))
    .with('u', () => buildCommand({ kind: 'undo', count }))
    .with('.', () => buildCommand({ kind: 'repeat', count: hasCount ? count : null }))
    .with('r', () => {
      const char = keys[counted.next + 1];

      return char === undefined ? MORE : buildCommand({ kind: 'replace', char, count });
    })
    .with('g', () => {
      if (!moves || hasCount) {
        return INVALID;
      }

      const second = keys[counted.next + 1];

      if (second === undefined) {
        return MORE;
      }

      return second === 'g' ? ({ kind: 'list-jump', to: 'first' } as const) : INVALID;
    })
    .with('G', () => (moves && !hasCount ? ({ kind: 'list-jump', to: 'last' } as const) : INVALID))
    .with('j', () => (moves && !hasCount ? ({ kind: 'list-move', delta: 1 } as const) : INVALID))
    .with('k', () => (moves && !hasCount ? ({ kind: 'list-move', delta: -1 } as const) : INVALID))
    .with('/', () => (moves && !hasCount ? buildCommand({ kind: 'clear-filter' }) : INVALID))
    .otherwise(() => INVALID);
}

// A count past this reads as this, so a long run of digits cannot loop for long.
const MAX_COUNT = 1000;

// Digits make a count, except a leading zero, which is the motion to the start.
function parseCount(
  keys: readonly string[],
  start: number,
): { readonly count: number | null; readonly next: number } {
  let next = start;
  let digits = '';

  while (next < keys.length) {
    const key = keys[next] ?? '';

    if (!/^[0-9]$/u.test(key) || (key === '0' && digits === '')) {
      break;
    }

    digits += key;
    next += 1;
  }

  return { count: digits === '' ? null : Math.min(Number(digits), MAX_COUNT), next };
}

function parseOperator(keys: readonly string[], index: number, outerCount: number): ParsedKeys {
  const operator = keys[index];

  if (operator !== 'd' && operator !== 'c' && operator !== 'y') {
    return INVALID;
  }

  const inner = parseCount(keys, index + 1);
  const count = Math.min(outerCount * (inner.count ?? 1), MAX_COUNT);
  const key = keys[inner.next];

  if (key === undefined) {
    return MORE;
  }

  if (key === operator) {
    return buildOperate(operator, { kind: 'line' }, count);
  }

  if (FIND_KEYS.has(key)) {
    return parseFind(keys, inner.next, (find, char) =>
      buildOperate(operator, { kind: 'motion', motion: { kind: 'find', find, char } }, count),
    );
  }

  if (key === 'i' || key === 'a') {
    const object = keys[inner.next + 1];

    if (object === undefined) {
      return MORE;
    }

    if (object !== 'w' && object !== 'W' && object !== '"' && object !== "'") {
      return INVALID;
    }

    return buildOperate(
      operator,
      { kind: 'object', textObject: { object: pickObjectName(object), around: key === 'a' } },
      count,
    );
  }

  const motion = pickMotion(key);

  return motion === null ? INVALID : buildOperate(operator, { kind: 'motion', motion }, count);
}

function buildOperate(operator: Operator, target: OperatorTarget, count: number): ParsedKeys {
  return buildCommand({ kind: 'operate', operator, target, count });
}

function buildCommand(command: NormalCommand): ParsedKeys {
  return { kind: 'command', command };
}

// The key at `index` is a find key, which takes the next key as its character.
function parseFind(
  keys: readonly string[],
  index: number,
  build: (find: FindKind, char: string) => ParsedKeys,
): ParsedKeys {
  const char = keys[index + 1];
  const find = keys[index];

  if (char === undefined) {
    return MORE;
  }

  if (find === 'f' || find === 't' || find === 'F' || find === 'T') {
    return build(find, char);
  }

  return INVALID;
}

function pickObjectName(key: 'w' | 'W' | '"' | "'"): TextObject['object'] {
  return match(key)
    .with('w', () => 'word' as const)
    .with('W', () => 'WORD' as const)
    .with('"', () => '"' as const)
    .with("'", () => "'" as const)
    .exhaustive();
}

function pickMotion(key: string): Motion | null {
  return match(key)
    .with('h', () => ({ kind: 'char-left' }) as const)
    .with('l', () => ({ kind: 'char-right' }) as const)
    .with('w', () => ({ kind: 'word-next', big: false }) as const)
    .with('W', () => ({ kind: 'word-next', big: true }) as const)
    .with('b', () => ({ kind: 'word-back', big: false }) as const)
    .with('B', () => ({ kind: 'word-back', big: true }) as const)
    .with('e', () => ({ kind: 'word-end', big: false }) as const)
    .with('E', () => ({ kind: 'word-end', big: true }) as const)
    .with('0', () => ({ kind: 'line-start' }) as const)
    .with('^', () => ({ kind: 'first-nonblank' }) as const)
    .with('$', () => ({ kind: 'line-end' }) as const)
    .with(';', () => ({ kind: 'find-repeat', reverse: false }) as const)
    .with(',', () => ({ kind: 'find-repeat', reverse: true }) as const)
    .otherwise(() => null);
}

// The keys wait for a character that they take as typed, so an arrow key must not stand for one.
export function isAwaitingChar(keys: readonly string[]): boolean {
  const counted = parseCount(keys, 0);
  const key = keys[counted.next];

  if (key === 'r' || FIND_KEYS.has(key ?? '')) {
    return keys.length === counted.next + 1;
  }

  if (key !== 'd' && key !== 'c' && key !== 'y') {
    return false;
  }

  const inner = parseCount(keys, counted.next + 1);

  return FIND_KEYS.has(keys[inner.next] ?? '') && keys.length === inner.next + 1;
}
