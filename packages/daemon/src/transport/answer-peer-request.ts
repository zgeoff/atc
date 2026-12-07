import { AtcError } from '@atcx/contract/light';
import { RPCHandlerCodec, StandardHandler } from '@orpc/server/standard';
import type { StandardLazyRequest, StandardResponse } from '@standard-server/core';
import { parseStandardUrl } from '@standard-server/core';
import { buildPeerError } from './build-peer-error';
import { DAEMON_ROUTER } from './daemon-router';
import { encodePeerError } from './encode-peer-error';
import { PEER_ERROR_STATUS_MAP } from './peer-error-status-map';
import { PEER_SERIALIZER } from './peer-serializer';
import type { ProcedureContext } from './procedure-context';
import { toPeerMethod } from './to-peer-method';

const PEER_HANDLER = new StandardHandler<ProcedureContext>(
  new RPCHandlerCodec(DAEMON_ROUTER, {
    serializer: PEER_SERIALIZER,
    errorStatusMap: { ...PEER_ERROR_STATUS_MAP },
  }),
  {
    clientInterceptors: [
      async (options) => {
        try {
          return await options.next();
        } catch (error) {
          throw buildPeerError(error);
        }
      },
    ],
  },
);

export async function answerPeerRequest(
  request: StandardLazyRequest,
  admitted: ProcedureContext | AtcError,
): Promise<StandardResponse> {
  if (admitted instanceof AtcError) {
    return encodePeerError(buildPeerError(admitted));
  }

  const handled = await PEER_HANDLER.handle(request, { context: admitted });

  if (handled.response !== undefined) {
    return handled.response;
  }

  const [pathname] = parseStandardUrl(request.url);
  const method = toPeerMethod(pathname) ?? pathname;

  return encodePeerError(
    buildPeerError(new AtcError('unknown_method', `unknown method '${method}'`)),
  );
}
