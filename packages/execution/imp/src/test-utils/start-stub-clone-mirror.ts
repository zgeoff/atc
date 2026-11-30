import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { cloneMirrorContract } from '@atcx/contract/clone-mirror';
import type { CloneMirrorFetchInput, CloneMirrorFetchOutput } from '@atcx/contract/clone-mirror';
import { implement } from '@orpc/server';
import { RPCHandler } from '@orpc/server/fetch';
import { registerTestCleanup } from '@zgeoff/testing';

interface StubCloneMirror {
  readonly socket: string;

  readonly requests: readonly CloneMirrorFetchInput[];

  readonly stop: () => Promise<void>;
}

type Answer = (input: CloneMirrorFetchInput) => Promise<CloneMirrorFetchOutput>;

export function startStubCloneMirror(answer: Answer): StubCloneMirror {
  // A Unix socket path holds about 100 bytes, which a long TMPDIR would exceed.
  const directory = mkdtempSync('/tmp/atc-cm-');
  const socket = join(directory, 'rpc.sock');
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

  const stop = async (): Promise<void> => {
    await server.stop(true);
  };

  registerTestCleanup(async () => {
    await stop();

    rmSync(directory, { recursive: true, force: true });
  });

  return { socket, requests, stop };
}
