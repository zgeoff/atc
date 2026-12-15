import type { LastFind } from './text-field';

export interface Row {
  readonly styled: string;
  readonly width: number;
}

// A stretch of a field's text, from `start` up to but not including `end`.
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

// Where a motion takes the caret. An inclusive motion takes in the character it lands on.
export interface MotionResult {
  readonly to: number;
  readonly inclusive: boolean;

  // the find to remember, set only by a find the user typed
  readonly find: LastFind | null;
}
