import { join } from 'node:path';
import { cloneMirrorContract } from '@atcx/contract/clone-mirror';
import type { CloneMirrorFetchInput, CloneMirrorFetchOutput } from '@atcx/contract/clone-mirror';
import { implement } from '@orpc/server';
import { RPCHandler } from '@orpc/server/fetch';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';

interface StubCloneMirror {
  readonly socket: string;

  readonly requests: readonly CloneMirrorFetchInput[];
}

type Answer = (input: CloneMirrorFetchInput) => Promise<CloneMirrorFetchOutput>;

// A mirror service on a Unix socket in a temporary folder, answering each request through `answer`.
export function startStubCloneMirror(answer: Answer): StubCloneMirror {
  const directory = createTempDir('atc-stub-clone-mirror-');
  const socket = join(directory.path, 'rpc.sock');
  const requests: CloneMirrorFetchInput[] = [];

  const router = implement(cloneMirrorContract).router({
    // oxlint-disable-next-line zgeoff/function-verb -- the contract names its procedure fetch
    fetch: implement(cloneMirrorContract.fetch).handler((call) => {
      requests.push(call.input);

      return answer(call.input);
    }),
  });

  const handler = new RPCHandler(router);

  const server = Bun.serve({
    unix: socket,
    // oxlint-disable-next-line zgeoff/function-verb -- Bun.serve names its handler fetch
    fetch: async (request) => {
      const result = await handler.handle(request, { prefix: '/' });

      return result.matched ? result.response : new Response('not found', { status: 404 });
    },
  });

  registerTestCleanup(() => server.stop(true));

  return { socket, requests };
}
