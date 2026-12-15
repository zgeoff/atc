import type { TextField } from './text-field';

// The hint row of a field in normal mode starts with the mode, and names the keys that mode takes.
export function formatModeHint(hint: string, field: Pick<TextField, 'vim'>): string {
  if (field.vim?.mode !== 'normal') {
    return hint;
  }

  const keys = hint
    .replace('type to filter, or a path (/ ~ .)', 'i or / to type')
    .replace('type to filter', 'i or / to type')
    .replace('↑↓ move', 'j/k move');

  return `NORMAL · ${keys}`;
}
