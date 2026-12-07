import { decodePeerMessage, isClientPeerSendMessage } from '@standard-server/peer';
import type { ClientPeerSendMessage } from '@standard-server/peer';

// A client's peer message holds a string id beside a kind that a client sends. A line of the
// session bridge holds a string id too, and no kind.
export function parsePeerLine(line: string): ClientPeerSendMessage | null {
  const decoded = decodePeerMessage(line);

  return decoded.matched && isClientPeerSendMessage(decoded.message) ? decoded.message : null;
}
