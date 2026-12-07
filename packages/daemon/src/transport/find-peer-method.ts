import { parseStandardUrl } from '@standard-server/core';
import type { ClientPeerSendMessage } from '@standard-server/peer';
import { toPeerMethod } from './to-peer-method';

export function findPeerMethod(message: ClientPeerSendMessage): string | null {
  return message.kind === 'request' ? toPeerMethod(parseStandardUrl(message.json.url)[0]) : null;
}
