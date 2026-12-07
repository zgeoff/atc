import type { ORPCError } from '@orpc/client';
import type { StandardResponse } from '@standard-server/core';
import { PEER_ERROR_STATUS_MAP } from './peer-error-status-map';
import { PEER_SERIALIZER } from './peer-serializer';

export function encodePeerError(error: ORPCError<string, unknown>): StandardResponse {
  return {
    status: PEER_ERROR_STATUS_MAP[error.code] ?? 500,
    headers: {},
    body: PEER_SERIALIZER.serialize(error.toJSON()),
  };
}
