import { createHmac } from 'node:crypto';

export function signLogCursorBody(secret: Uint8Array, body: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}
