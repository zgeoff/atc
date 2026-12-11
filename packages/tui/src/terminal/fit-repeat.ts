// The length a paste or a counted insert may grow a field to.
const MAX_REPEAT_LENGTH = 100_000;

// How many whole copies of `text` a paste or a counted insert puts in a field of `length`: the
// count, cut back so the field stays within the limit, down to none.
export function fitRepeat(length: number, text: string, count: number): number {
  if (text === '') {
    return 0;
  }

  const room = Math.floor((MAX_REPEAT_LENGTH - length) / text.length);

  return Math.max(0, Math.min(count, room));
}
