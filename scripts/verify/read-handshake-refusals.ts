import type { StreamClient } from '@wringer/stream';
import { collectHandshakeRefusals } from './collect-handshake-refusals.ts';
import type { HandshakeRefusal } from './collect-handshake-refusals.ts';
import { readStreamLines } from './read-stream-lines.ts';

// The listener logs a refusal after it closes the connection, which can come after the gateway's
// call has answered, so a read waits this long for one.
const SETTLE_MS = 5000;

export async function readHandshakeRefusals(
  client: StreamClient,
): Promise<{ refusals: HandshakeRefusal[] }> {
  const deadline = Date.now() + SETTLE_MS;

  for (;;) {
    const lines = await readStreamLines(client, 'daemon');

    const refusals = collectHandshakeRefusals(lines);

    if (refusals.length > 0 || Date.now() >= deadline) {
      return { refusals };
    }

    await Bun.sleep(200);
  }
}
