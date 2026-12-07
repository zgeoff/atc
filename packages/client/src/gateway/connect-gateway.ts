import type { FleetProcedures } from '@atcx/contract';
import { CONTRACT_MAJOR, GATEWAY_MAJOR_HEADER, GATEWAY_RPC_PATH } from '@atcx/contract/light';
import { ORPCError, ResponseError, createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { RetryLinkPlugin } from '@orpc/client/plugins';
import { toGatewayError } from './to-gateway-error';

export interface GatewayOptions {
  // the gateway's origin; the client calls `${url}/rpc`
  url: string;

  // a service token, a client_credentials access token, or an OAuth access token; a function is
  // called before each call and each stream reconnect, so a short-lived token can renew
  token: string | (() => string | Promise<string>);

  fetch?: typeof fetch;
}

const STREAM_PATH = 'events.stream';

// A server answer is final, except one a later try can change.
const RETRIED_CODES: ReadonlySet<string> = new Set([
  'daemon_unavailable',
  'connection_lost',
  'timeout',
]);

// The typed fleet API of an atc-gateway. Each call sends the bearer and the major version of the
// contract this client was built against, and a dropped event stream opens again after its last
// event id with a fresh token.
export function connectGateway(options: GatewayOptions): FleetProcedures {
  const send = options.fetch ?? globalThis.fetch;

  const link = new RPCLink({
    origin: options.url.replace(/\/+$/u, ''),
    url: GATEWAY_RPC_PATH,
    fetch: async (url, init) => {
      const response = await send(new Request(url, init));

      if (response.status === 401) {
        throw new ORPCError('UNAUTHORIZED', {
          message: 'the gateway refused the bearer token',
          cause: new ResponseError({ response: { status: 401, headers: {}, body: undefined } }),
        });
      }

      return response;
    },
    headers: async () => {
      const token = typeof options.token === 'function' ? await options.token() : options.token;

      return { authorization: `Bearer ${token}`, [GATEWAY_MAJOR_HEADER]: String(CONTRACT_MAJOR) };
    },
    interceptors: [
      async (call) => {
        try {
          return await call.next();
        } catch (error) {
          throw toGatewayError(error);
        }
      },
    ],
    plugins: [
      new RetryLinkPlugin({
        default: {
          retry: (call) => (call.path.join('.') === STREAM_PATH ? Number.POSITIVE_INFINITY : 0),
          shouldRetry: (attempt) => {
            const error: unknown = attempt.error;

            return !(error instanceof ORPCError) || RETRIED_CODES.has(String(error.code));
          },
        },
      }),
    ],
  });

  return createORPCClient<FleetProcedures>(link);
}
