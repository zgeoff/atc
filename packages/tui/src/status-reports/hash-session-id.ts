import { createHash } from 'node:crypto';

const HASH_LENGTH = 10;

// The same hash for each session, whatever the form of its id, so an old UUID fits a segment.
export function hashSessionID(sessionID: string): string {
  return createHash('sha256').update(sessionID).digest('hex').slice(0, HASH_LENGTH);
}
