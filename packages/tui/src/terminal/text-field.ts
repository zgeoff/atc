import type { NormalCommand } from './normal-command';

export interface VimState {
  readonly mode: 'insert' | 'normal';

  // the keys of a normal-mode command that waits for more, such as `2d` or `g`
  readonly pending: readonly string[];

  // the unnamed register
  readonly register: string;
  readonly lastFind: LastFind | null;
  readonly undo: readonly Snapshot[];
  readonly redo: readonly Snapshot[];
  readonly lastChange: LastChange | null;
  readonly visit: InsertVisit | null;
}

// The caret and scroll are UTF-16 indexes into the text. Only the vim keymap sets `vim`: a field
// without it is in insert mode with nothing to undo.
export interface TextField {
  readonly value: string;
  readonly caret: number;
  readonly scroll: number;
  readonly vim?: VimState;
}

export interface Snapshot {
  readonly value: string;
  readonly caret: number;
}

export interface LastFind {
  readonly find: 'f' | 't' | 'F' | 'T';
  readonly char: string;
}

// What `.` repeats: the normal-mode command, and the text typed in the insert visit it began.
interface LastChange {
  readonly command: NormalCommand;
  readonly typed: string;
}

// An insert visit runs from entering insert mode to Esc. `before` is the field when the command
// that began the visit started, so one undo step covers the command and the typing; a null command
// marks a field that starts in insert mode.
export interface InsertVisit {
  readonly before: Snapshot;
  readonly command: NormalCommand | null;
  readonly typed: string;
}

export function buildVimState(field: Pick<TextField, 'caret' | 'value'>): VimState {
  return {
    mode: 'insert',
    pending: [],
    register: '',
    lastFind: null,
    undo: [],
    redo: [],
    lastChange: null,
    visit: { before: { value: field.value, caret: field.caret }, command: null, typed: '' },
  };
}
