import { ORPCError } from '@orpc/server';

interface FleetErrorOptions {
  readonly message: string;
  readonly data?: unknown;
  readonly cause?: unknown;
}

// An oRPC error of a code. The procedure that throws it marks a code in its error map as a
// defined error, so an oRPC client reads it as one the procedure declares.
export function buildFleetError(
  code: string,
  options: FleetErrorOptions,
): ORPCError<string, unknown> {
  return new ORPCError(code, {
    message: options.message,
    data: options.data,
    cause: options.cause,
  });
}
