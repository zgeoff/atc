import type { Database } from 'bun:sqlite';
import { GRANT_SCOPES } from '@atcx/contract';
import type { GrantScope } from '@atcx/contract';
import { openMCPAuth } from '@zgeoff/mcp-auth';
import type { GrantID, MCPAuth, SecuritySink, ServiceTokenFile } from '@zgeoff/mcp-auth';
import type { Clock } from '@zgeoff/std';
import { ATC_AUTH_PATHS, ATC_AUTH_TABLES, SERVICE_TOKEN_PREFIX } from './constants';
import { runGrantMigration } from './run-grant-migration';
import { writeClientScopes } from './write-client-scopes';

export type ATCAuth = MCPAuth<GrantScope>;

interface ATCAuthOptions {
  readonly database: Database;

  // The public origin: the issuer, with `<origin>/mcp` the one resource.
  readonly origin: string;
  readonly clock: Pick<Clock, 'now'>;
  readonly security: SecuritySink;
  readonly serviceTokens: ServiceTokenFile<GrantScope> | null;
  readonly onGrantRevoked: (grantID: GrantID) => void;
}

export async function openATCAuth(options: ATCAuthOptions): Promise<ATCAuth> {
  runGrantMigration(options.database, options.clock.now());

  const auth = await openMCPAuth<GrantScope>({
    database: options.database,
    origin: options.origin,
    productName: 'atc',
    scopes: GRANT_SCOPES,
    paths: ATC_AUTH_PATHS,
    tables: ATC_AUTH_TABLES,
    clock: { now: () => options.clock.now() },
    security: options.security,
    onGrantRevoked: options.onGrantRevoked,
    ...(options.serviceTokens === null
      ? {}
      : { serviceTokens: { prefix: SERVICE_TOKEN_PREFIX, file: options.serviceTokens } }),
  });

  writeClientScopes(options.database);

  return auth;
}
