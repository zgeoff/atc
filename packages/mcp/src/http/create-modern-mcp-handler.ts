import { createMcpHandler } from '@modelcontextprotocol/server';
import type { AuthInfo, McpServer } from '@modelcontextprotocol/server';
import invariant from 'tiny-invariant';
import type { VerifiedAccess } from '../auth/types';

interface ModernMCPHandlerDeps {
  readonly createServer: (access: VerifiedAccess, bearer: string) => McpServer;
}

export interface ModernMCPHandler {
  readonly answer: (
    request: Request,
    access: VerifiedAccess,
    authInfo: AuthInfo,
  ) => Promise<Response>;
  readonly close: () => Promise<void>;
}

// The SDK builds a fresh server for every request of the stateless `2026-07-28` revision, so each
// server must look up the access verified for its own request instead of sharing one.
export function createModernMCPHandler(deps: ModernMCPHandlerDeps): ModernMCPHandler {
  const accesses = new WeakMap<Request, { access: VerifiedAccess; bearer: string }>();

  const handler = createMcpHandler(
    (context) => {
      const verified =
        context.requestInfo === undefined ? undefined : accesses.get(context.requestInfo);

      invariant(verified, 'the SDK built a server for a request that carries no verified access');

      return deps.createServer(verified.access, verified.bearer);
    },
    { legacy: 'reject' },
  );

  return {
    answer: (request, access, authInfo) => {
      accesses.set(request, { access, bearer: authInfo.token });

      return handler.fetch(request, { authInfo });
    },
    close: () => handler.close(),
  };
}
