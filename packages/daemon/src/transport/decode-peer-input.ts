import { isRecord } from '@atc/core';
import type { StandardLazyRequest } from '@standard-server/core';
import { PEER_SERIALIZER } from './peer-serializer';

export async function decodePeerInput(
  request: StandardLazyRequest,
): Promise<Readonly<Record<string, unknown>>> {
  const body = await request.resolveBody();

  const input: unknown = PEER_SERIALIZER.deserialize(body);

  return isRecord(input) ? input : {};
}
