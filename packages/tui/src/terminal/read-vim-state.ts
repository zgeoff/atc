import { buildVimState } from './text-field';
import type { TextField, VimState } from './text-field';

// A field no vim key has touched is in insert mode with nothing to undo.
export function readVimState(field: TextField): VimState {
  return field.vim ?? buildVimState(field);
}
