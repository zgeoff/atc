import { expect, test } from 'bun:test';
import { MalformedResponseError, ORPCError } from '@orpc/client';
import { toGatewayError } from './to-gateway-error';

test.each([
  { status: 403, code: 'FORBIDDEN' },
  { status: 404, code: 'NOT_FOUND' },
  { status: 502, code: 'BAD_GATEWAY' },
  { status: 418, code: 'MALFORMED_ORPC_ERROR_RESPONSE' },
])('it names an answer of HTTP $status that is no oRPC answer $code', (row) => {
  const malformed = new MalformedResponseError({
    response: { status: row.status, headers: {}, body: undefined },
  });

  expect(toGatewayError(malformed)).toMatchObject({ code: row.code, cause: malformed });
});

test('it passes an oRPC error through', () => {
  const error = new ORPCError('daemon_unavailable', { message: 'the daemon is down' });

  expect(toGatewayError(error)).toBe(error);
});

test('it passes a failure of the network through', () => {
  const error = new TypeError('fetch failed');

  expect(toGatewayError(error)).toBe(error);
});

test('it passes through an answer of HTTP 200 that is no oRPC answer', () => {
  const malformed = new MalformedResponseError({
    response: { status: 200, headers: {}, body: null },
  });

  expect(toGatewayError(malformed)).toBe(malformed);
});
