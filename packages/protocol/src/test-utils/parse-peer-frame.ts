import { RPCSerializer } from '@orpc/client';
import {
  decodePeerMessage,
  isPeerCancelMessage,
  isPeerEventStreamMessage,
  isPeerResponseMessage,
} from '@standard-server/peer';
import type { PeerMessage } from '@standard-server/peer';

export type PeerFrame =
  | {
      readonly kind: 'response';
      readonly id: string;
      readonly status: number;
      readonly headers: Readonly<Record<string, string | string[] | undefined>>;
      readonly body: unknown;
    }
  | { readonly kind: 'event'; readonly id: string; readonly event: string; readonly data: unknown }
  | { readonly kind: 'abort'; readonly id: string };

export function parsePeerFrame(line: string): PeerFrame {
  const decoded = decodePeerMessage(line);

  if (!decoded.matched) {
    throw new TypeError(`a peer frame is a JSON object with a string id and kind, not ${line}`);
  }

  return toPeerFrame(decoded.message, line);
}

const SERIALIZER = new RPCSerializer();

function toPeerFrame(message: PeerMessage, line: string): PeerFrame {
  if (isPeerResponseMessage(message)) {
    const body = message.json.body;

    return {
      kind: 'response',
      id: message.id,
      status: message.json.status ?? 200,
      headers: message.json.headers ?? {},
      body: body === undefined ? undefined : SERIALIZER.deserialize(body),
    };
  }

  if (isPeerEventStreamMessage(message)) {
    const data = message.json.data;

    return {
      kind: 'event',
      id: message.id,
      event: message.json.event ?? 'message',
      data: data === undefined ? undefined : SERIALIZER.deserialize(data),
    };
  }

  if (isPeerCancelMessage(message)) {
    return { kind: 'abort', id: message.id };
  }

  throw new TypeError(`a daemon sends a response, a stream event or a cancel, not ${line}`);
}
