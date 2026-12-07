import type { CloneSource, CloneSourceRequest, NoCloneSource } from '@atc/plugin-api';
import { cloneMirrorContract } from '@atcx/contract/clone-mirror';
import type { CloneMirrorClient } from '@atcx/contract/clone-mirror';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';

interface CloneSourceOptions {
  readonly socket: string;
  readonly clock?: Pick<Clock, 'schedule'> | undefined;
}

const CLONE_MIRROR_TIMEOUT_MS = 10_000;

// oRPC needs an origin to build requests; the socket path decides where they go.
const MIRROR_ORIGIN = 'http://clone-mirror';

export function makeCloneSource(
  options: CloneSourceOptions,
): (request: CloneSourceRequest) => Promise<CloneSource | NoCloneSource> {
  const clock = options.clock ?? systemClock;

  const link = new RPCLink({
    origin: MIRROR_ORIGIN,
    fetch: (url, init) => fetch(url, { ...init, unix: options.socket }),
  });

  const client: CloneMirrorClient = createORPCClient(link);
  const answerSchema = cloneMirrorContract.fetch['~orpc'].outputSchemas?.[0];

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

      const parsed = await answerSchema?.['~standard'].validate(answer);

      if (parsed === undefined || parsed.issues !== undefined) {
        return { ok: false, reason: 'the mirror service failed: its answer names no clone source' };
      }

      return parsed.value;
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
