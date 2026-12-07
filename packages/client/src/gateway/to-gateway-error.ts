import { COMMON_ERROR_STATUS_MAP, MalformedResponseError, ORPCError } from '@orpc/client';

// A refusal that is no oRPC answer, such as one a proxy wrote, as the oRPC error that its HTTP
// status names. Any other error passes through, so a successful status with a body that is no
// oRPC answer stays a failure that a stream opens again after.
export function toGatewayError(error: unknown): unknown {
  if (!(error instanceof MalformedResponseError) || error.response.status < 400) {
    return error;
  }

  const status = error.response.status;
  const named = Object.entries(COMMON_ERROR_STATUS_MAP).find(([, known]) => known === status);

  return new ORPCError(named?.[0] ?? 'MALFORMED_ORPC_ERROR_RESPONSE', {
    message: error.message,
    cause: error,
  });
}
