import type { LogCursorPayload } from './log-cursor-payload';
import { signLogCursorBody } from './sign-log-cursor-body';

// A cursor holds the position and the binding of the call that made it: the session and the
// caller. The daemon signs it with a secret of its own, so a cursor from another daemon, or one
// that anyone edited, fails the check. It carries no path.
export function buildLogCursor(secret: Uint8Array, payload: LogCursorPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');

  return `${body}.${signLogCursorBody(secret, body)}`;
}
