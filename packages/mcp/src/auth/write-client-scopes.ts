import type { Database } from 'bun:sqlite';
import { GRANT_SCOPES } from '@atcx/contract';

// @zgeoff/mcp-auth stores the server's scopes in a client's row when the owner adds the client, and
// refuses an authorization for any scope missing there. Without this write, a client added before a
// scope existed could never ask the owner for it. The owner still approves each scope.
export function writeClientScopes(sqlite: Database): void {
  const scopes = JSON.stringify([...GRANT_SCOPES, 'offline_access']);

  sqlite.run('update "oauthClient" set "scopes" = ? where "scopes" is not ?', [scopes, scopes]);
}
