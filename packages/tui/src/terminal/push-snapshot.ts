import type { Snapshot } from './text-field';

const UNDO_LIMIT = 100;

export function pushSnapshot(stack: readonly Snapshot[], snapshot: Snapshot): readonly Snapshot[] {
  return [...stack.slice(-(UNDO_LIMIT - 1)), snapshot];
}
