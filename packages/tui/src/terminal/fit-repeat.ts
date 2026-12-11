// The length a counted repeat may grow a field to.
const MAX_REPEAT_LENGTH = 100_000;

// How many copies of `text` a counted repeat puts in a field of `length`: the count, cut back so the
// field stays within the limit, and never below one copy.
export function fitRepeat(length: number, text: string, count: number): number {
  if (text === '') {
    return 1;
  }

  const room = Math.floor((MAX_REPEAT_LENGTH - length) / text.length);

  return Math.max(1, Math.min(count, room));
}
