import { cols } from './cols';
import { boxBottom, boxDivider, boxRow, boxTop, dimRow, drawBox } from './draw-box';
import type { TextField } from './key';
import { truncate } from './truncate';
import type { Row } from './types';
import { writeOut } from './write-out';

const ESC = '\u001B';

export function getPickerWidth(): number {
  return Math.min(cols() - 4, 90);
}

export interface PickerView {
  title: string;
  items: readonly string[];
  selected: number;

  // False scrolls the list to the selected row without highlighting it.
  highlighted?: boolean;
  input: TextField;
  placeholder?: string;
  hint: string;

  dimmed?: ReadonlySet<number>;
}

export function drawPicker(view: PickerView, write: (chunk: string) => void = writeOut) {
  const width = getPickerWidth();
  const rowsList: Row[] = [boxTop(width, view.title)];
  const visible = planPickerWindow(view.items.length, view.selected);

  if (visible.start > 0) {
    rowsList.push(dimRow(width, `↑ ${visible.start} more`));
  }

  for (const [offset, item] of view.items.slice(visible.start, visible.end).entries()) {
    const index = visible.start + offset;
    const sel = index === view.selected && view.highlighted !== false;
    const truncated = truncate(item, width - 4);
    const dim = view.dimmed?.has(index) === true;
    const inverse = sel ? `${ESC}[7m${truncated.padEnd(width - 4)}${ESC}[0m` : truncated;
    const styled = dim ? `${ESC}[90m${inverse}${ESC}[0m` : inverse;
    const plainLen = sel ? width - 4 : truncated.length;

    rowsList.push(boxRow(width, styled, plainLen));
  }

  if (visible.end < view.items.length) {
    rowsList.push(dimRow(width, `↓ ${view.items.length - visible.end} more`));
  }

  const inputMax = width - 8;
  const shown = planInputWindow(view.input.value, view.input.caret, inputMax);
  let inputStyled: string;
  let inputLen: number;

  if (shown.text === '' && view.placeholder !== undefined && view.placeholder !== '') {
    const ph = truncate(view.placeholder, width - 8);

    inputStyled = `> ${ESC}[93m█${ESC}[0m${ESC}[90m ${ph}${ESC}[0m`;
    inputLen = 2 + 1 + 1 + ph.length;
  } else if (shown.caret >= shown.text.length) {
    inputStyled = `> ${shown.text}${ESC}[93m█${ESC}[0m`;
    inputLen = 2 + shown.text.length + 1;
  } else {
    const before = shown.text.slice(0, shown.caret);

    // A character outside the BMP takes two UTF-16 units, and the caret styles both.
    const units = (shown.text.codePointAt(shown.caret) ?? 0) > 0xff_ff ? 2 : 1;
    const under = shown.text.slice(shown.caret, shown.caret + units);
    const after = shown.text.slice(shown.caret + units);

    inputStyled = `> ${before}${ESC}[7;93m${under}${ESC}[0m${after}`;
    inputLen = 2 + shown.text.length;
  }

  rowsList.push(
    boxRow(width, inputStyled, inputLen),
    boxDivider(width),
    dimRow(width, view.hint),
    boxBottom(width),
  );

  drawBox(rowsList, write);
}

interface PickerWindow {
  readonly start: number;
  readonly end: number;
}

const PICKER_WINDOW_ROWS = 10;

function planPickerWindow(count: number, selected: number): PickerWindow {
  if (count <= PICKER_WINDOW_ROWS) {
    return { start: 0, end: count };
  }

  const edgeItems = PICKER_WINDOW_ROWS - 1;

  if (selected < edgeItems) {
    return { start: 0, end: edgeItems };
  }

  const hiddenBelow = count - selected - 1;

  if (hiddenBelow <= 1) {
    return { start: count - edgeItems, end: count };
  }

  return { start: selected - edgeItems + 2, end: selected + 1 };
}

interface InputWindow {
  readonly text: string;
  readonly caret: number;
}

// Shows the end of a text too long for the row, as a shell does, and moves the window back only
// when the caret goes past its start. An ellipsis marks each cut end.
function planInputWindow(input: string, caret: number, max: number): InputWindow {
  if (input.length <= max) {
    return { text: input, caret };
  }

  const span = max - 1;
  const start = Math.min(caret, input.length - span);

  if (start === input.length - span) {
    return { text: `…${input.slice(start)}`, caret: caret - start + 1 };
  }

  if (start === 0) {
    return { text: `${input.slice(0, span)}…`, caret };
  }

  return { text: `…${input.slice(start, start + span - 1)}…`, caret: 1 };
}
