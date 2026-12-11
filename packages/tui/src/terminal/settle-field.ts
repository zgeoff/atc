import type { TextField, VimState } from './text-field';

// A field with its state unchanged keeps its identity, so a key that does nothing reads as none.
export function settleField(
  field: TextField,
  vim: VimState,
  value: string,
  caret: number,
): TextField {
  if (value === field.value && caret === field.caret && vim === field.vim) {
    return field;
  }

  return { ...field, value, caret, vim };
}
