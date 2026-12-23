export const GRANT_SCOPES = ['read', 'message', 'spawn', 'kill', 'transcript', 'widen'] as const;

export type GrantScope = (typeof GRANT_SCOPES)[number];
