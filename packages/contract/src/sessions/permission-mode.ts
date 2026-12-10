import { z } from 'zod';

// Claude's names, since Claude has the most modes; each other harness takes a subset of them.
export const PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const PERMISSION_MODE_SCHEMA = z.enum(PERMISSION_MODES, {
  error: `permissionMode takes ${PERMISSION_MODES.join(', ')}`,
});
