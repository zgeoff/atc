import type { CloneSource, CloneSourceRequest, NoCloneSource } from '@atc/plugin-api';
import type { CloneMirrorClient } from '@atcx/contract/clone-mirror';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';

interface CloneSourceOptions {
  readonly socket: string;
  readonly clock?: Pick<Clock, 'schedule'> | undefined;
}

export const CLONE_MIRROR_TIMEOUT_MS = 10_000;

// oRPC needs a base URL to build requests; the socket path decides where they go.
const MIRROR_URL = 'http://clone-mirror';

// Asks the mirror service on `socket` for a closer copy of the repository. It sends no credential:
// the operator puts the socket where only the daemon can connect.
export function createCloneSource(
  options: CloneSourceOptions,
): (request: CloneSourceRequest) => Promise<CloneSource | NoCloneSource> {
  const clock = options.clock ?? systemClock;

  const link = new RPCLink({
    url: MIRROR_URL,
    // oxlint-disable-next-line zgeoff/function-verb -- RPCLink names its transport option fetch
    fetch: (request) => fetch(request, { unix: options.socket }),
  });

  const client: CloneMirrorClient = createORPCClient(link);

  return async (request) => {
    const controller = new AbortController();

    const cancel = clock.schedule(() => {
      controller.abort();
    }, CLONE_MIRROR_TIMEOUT_MS);

    try {
      const answer = await client.fetch(
        {
          url: request.url,
          ref: request.ref,
          ...(request.sha === undefined ? {} : { sha: request.sha }),
        },
        { signal: controller.signal },
      );

      return answer;
    } catch (error) {
      return {
        ok: false,
        reason: controller.signal.aborted
          ? `the mirror service took over ${CLONE_MIRROR_TIMEOUT_MS} ms`
          : `the mirror service failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    } finally {
      cancel();
    }
  };
}
