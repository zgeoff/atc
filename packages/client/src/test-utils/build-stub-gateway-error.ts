// The answer of a gateway to a call that failed with an error code: the oRPC error body, with the
// status the gateway gives a fleet code.
export function buildStubGatewayError(code: string): Response {
  return Response.json(
    { json: { defined: true, code, message: `${code} happened` } },
    { status: 500 },
  );
}
