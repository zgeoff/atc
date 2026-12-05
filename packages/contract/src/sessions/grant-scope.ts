export const GRANT_SCOPES = ['read', 'message', 'spawn', 'kill', 'transcript'] as const;

export type GrantScope = (typeof GRANT_SCOPES)[number];
