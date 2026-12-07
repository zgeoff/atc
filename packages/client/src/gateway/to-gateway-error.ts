import { COMMON_ERROR_STATUS_MAP, MalformedResponseError, ORPCError } from '@orpc/client';

// An answer that is no oRPC answer, such as one a proxy wrote, as the oRPC error that its HTTP
// status names. Any other error passes through.
export function toGatewayError(error: unknown): unknown {
  if (!(error instanceof MalformedResponseError)) {
    return error;
  }

  const status = error.response.status;
  const named = Object.entries(COMMON_ERROR_STATUS_MAP).find(([, known]) => known === status);

  return new ORPCError(named?.[0] ?? 'MALFORMED_ORPC_ERROR_RESPONSE', {
    message: error.message,
    cause: error,
  });
}
