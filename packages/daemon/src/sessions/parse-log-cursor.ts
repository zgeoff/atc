import { timingSafeEqual } from 'node:crypto';
import { LOG_CURSOR_PAYLOAD_SCHEMA } from './log-cursor-payload';
import type { LogCursorPayload } from './log-cursor-payload';
import { signLogCursorBody } from './sign-log-cursor-body';

// The payload, or null for a cursor that is malformed, signed by another secret, or edited.
export function parseLogCursor(secret: Uint8Array, cursor: string): LogCursorPayload | null {
  const [body, signature, ...rest] = cursor.split('.');

  if (body === undefined || signature === undefined || rest.length > 0) {
    return null;
  }

  const expected = Buffer.from(signLogCursorBody(secret, body));
  const given = Buffer.from(signature);

  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null;
  }

  try {
    const parsed = LOG_CURSOR_PAYLOAD_SCHEMA.safeParse(
      JSON.parse(Buffer.from(body, 'base64url').toString()),
    );

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
