import { cols } from './cols';
import { boxBottom, boxDivider, boxRow, boxTop, dimRow, drawBox } from './draw-box';
import { formatModeHint } from './format-mode-hint';
import { PICKER_WINDOW_ROWS } from './picker-window-rows';
import { planInputScroll } from './plan-input-scroll';
import type { TextField } from './text-field';
import { truncate } from './truncate';
import type { Row } from './types';
import { writeOut } from './write-out';

const ESC = '\u001B';

export function getPickerWidth(): number {
  return Math.min(cols() - 4, 90);
}

export function getPickerInputWidth(): number {
  return getPickerWidth() - 8;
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

  // text drawn dimmed after a row's item, keyed by row index
  details?: ReadonlyMap<number, string>;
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
    const detail = view.details?.get(index);
    const text = detail === undefined ? item : `${item}  ${detail}`;
    const truncated = truncate(text, width - 4);
    const dim = view.dimmed?.has(index) === true;
    let inverse = truncated;

    if (sel) {
      inverse = `${ESC}[7m${truncated.padEnd(width - 4)}${ESC}[0m`;
    } else if (detail !== undefined) {
      inverse = dimDetail(truncated, truncate(item, width - 4).length);
    }

    const styled = dim ? `${ESC}[90m${inverse}${ESC}[0m` : inverse;
    const plainLen = sel ? width - 4 : truncated.length;

    rowsList.push(boxRow(width, styled, plainLen));
  }

  if (visible.end < view.items.length) {
    rowsList.push(dimRow(width, `↓ ${view.items.length - visible.end} more`));
  }

  const field = view.input;
  const shown = planInputWindow(field, getPickerInputWidth());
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

    // normal mode draws a bold block, which tells it from the insert caret
    const caretStyle = field.vim?.mode === 'normal' ? `${ESC}[1;7;93m` : `${ESC}[7;93m`;

    inputStyled = `> ${before}${caretStyle}${under}${ESC}[0m${after}`;
    inputLen = 2 + shown.text.length;
  }

  rowsList.push(
    boxRow(width, inputStyled, inputLen),
    boxDivider(width),
    dimRow(width, formatModeHint(view.hint, view.input)),
    boxBottom(width),
  );

  drawBox(rowsList, write);
}

interface PickerWindow {
  readonly start: number;
  readonly end: number;
}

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

function dimDetail(text: string, start: number): string {
  return text.length <= start
    ? text
    : `${text.slice(0, start)}${ESC}[90m${text.slice(start)}${ESC}[0m`;
}

interface InputWindow {
  readonly text: string;
  readonly caret: number;
}

// The field's scroll is clamped again here, so a box that a resize narrowed still shows the caret.
function planInputWindow(field: TextField, max: number): InputWindow {
  const input = field.value;
  const caret = field.caret;

  if (input.length <= max) {
    return { text: input, caret };
  }

  const start = planInputScroll(input, caret, field.scroll, max);

  if (start === input.length - (max - 1)) {
    return { text: `…${formatCut(input.slice(start))}`, caret: caret - start + 1 };
  }

  if (start === 0) {
    return { text: `${formatCut(input.slice(0, max - 1))}…`, caret };
  }

  return {
    text: `…${formatCut(input.slice(start, start + max - 2))}…`,
    caret: caret - start + 1,
  };
}

// A cut through a character outside the BMP leaves half of it, which a terminal draws as �. A
// space keeps the caret's column.
function formatCut(text: string): string {
  return text.replace(/^[\uDC00-\uDFFF]/u, ' ').replace(/[\uD800-\uDBFF]$/u, ' ');
}
