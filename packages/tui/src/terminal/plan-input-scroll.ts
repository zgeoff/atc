// A value wider than the box hides text behind a `…` at either end: the head shows width - 1
// characters, the tail width - 1, and a window between them width - 2. The scroll, the index of
// the first character shown, moves only when the caret would leave the window.
export function planInputScroll(
  value: string,
  caret: number,
  scroll: number,
  width: number,
): number {
  if (value.length <= width) {
    return 0;
  }

  const tail = value.length - (width - 1);
  const start = Math.min(Math.max(scroll, 0), tail);

  if (caret < start) {
    return caret;
  }

  if (caret < getWindowEnd(start, tail, value.length, width)) {
    return start;
  }

  if (caret < width - 1) {
    return 0;
  }

  return Math.min(tail, caret - width + 3);
}

// A caret at the window's end would sit on the `…` that hides the rest of the value.
function getWindowEnd(start: number, tail: number, length: number, width: number): number {
  if (start === 0) {
    return width - 1;
  }

  return start === tail ? length + 1 : start + width - 2;
}
