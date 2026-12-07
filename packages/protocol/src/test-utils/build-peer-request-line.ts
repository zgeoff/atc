import { RPCSerializer } from '@orpc/client';

const SERIALIZER = new RPCSerializer();

export function buildPeerRequestLine(
  id: string,
  path: string,
  input: unknown,
  headers: Readonly<Record<string, string>> = {},
): string {
  const message = {
    id,
    kind: 'request',
    json: {
      url: path,
      ...(Object.keys(headers).length === 0 ? {} : { headers }),
      body: SERIALIZER.serialize(input),
    },
  };

  return `${JSON.stringify(message)}\n`;
}
