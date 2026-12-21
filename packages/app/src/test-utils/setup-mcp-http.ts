import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePaths } from '@atc/config';
import { startDaemon } from '@atc/daemon';
import type { DaemonHandle } from '@atc/daemon';
import { buildTestStoreOptions } from '@atc/daemon/test-utils/build-test-store-options';
import { createFleetRouter } from '@atc/fleet-api';
import { createTransportCaller, openATCAuthAdmin, startMCPHTTPServer } from '@atc/mcp';
import { buildStubAuthenticator } from '@atc/mcp/test-utils/build-stub-authenticator';
import { createMigratedAuthDB } from '@atc/mcp/test-utils/create-migrated-auth-db';
import { openTestAuthDatabase } from '@atc/mcp/test-utils/open-test-auth-database';
import { runPasskeyEnrollment } from '@atc/mcp/test-utils/run-passkey-enrollment';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createDaemonClient } from '@atc/protocol/client';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { LOCAL_FLEET_CONTRACT } from '@atcx/contract';
import { systemClock } from '@zgeoff/std';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildLocalTarget } from './build-local-target';

interface MCPHTTPSetupOptions {
  readonly allowedHosts?: readonly string[];
}

export async function setupMCPHTTP(options: MCPHTTPSetupOptions = {}) {
  const temporaryDirectory = createTempDir('atc-mcp-http-');

  // Registered after the directory, so it releases first: each part stops
  // before the one it depends on, and the directory goes last.
  const stack = new AsyncDisposableStack();

  const teardown = registerTestCleanup(() => stack.disposeAsync());

  stack.defer(temporaryDirectory.remove);

  const socketPath = join(temporaryDirectory.path, 'daemon.sock');
  const paths = resolvePaths({ HOME: temporaryDirectory.path });

  mkdirSync(paths.stateDir, { recursive: true });

  const dbPath = paths.mcpAuthDBFile;
  const stateDBPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(stateDBPath);

  await createMigratedAuthDB(dbPath);

  const requests: string[] = [];
  const security: string[] = [];

  const startTestDaemon = (principals: ReadonlyMap<string, readonly string[]> | null = null) =>
    startDaemon({
      socketPath,
      reporterSocketPath: join(temporaryDirectory.path, 'reporter.sock'),
      build: 'atc/test-build',
      targets: [buildLocalTarget()],
      legacyBrokerPlaceholders: [],
      adapter: buildMockAgentAdapter(),
      ...buildTestStoreOptions(stateDBPath),
      statusPath: join(temporaryDirectory.path, 'status.json'),
      principals,
    });

  let daemon: DaemonHandle = await startTestDaemon();

  stack.defer(() => daemon.stop());

  const caller = createTransportCaller(socketPath, 'atc/test-build', (path) =>
    createDaemonClient(path),
  );

  stack.defer(() => caller.stop());

  const server = await startMCPHTTPServer({
    caller,
    router: createFleetRouter({ caller, contract: LOCAL_FLEET_CONTRACT }),
    build: 'atc/test-build',
    host: '127.0.0.1',
    port: 0,
    publicURL: null,
    allowedHosts: options.allowedHosts ?? [],
    trustForwardedFrom: [],
    dbPath,
    openAuthDatabase: openTestAuthDatabase,
    printRequest: (line) => {
      requests.push(line);
    },
    printSecurity: (line) => {
      security.push(line);
    },
  });

  stack.defer(() => server.stop());

  const sqlite = openTestAuthDatabase(dbPath);

  stack.defer(() => {
    sqlite.close();
  });

  const admin = await openATCAuthAdmin(sqlite, systemClock);

  stack.defer(() => admin.close());

  const authenticator = buildStubAuthenticator();

  const enrollmentToken = await admin.passkeys.createEnrollmentToken();

  await runPasskeyEnrollment(server, enrollmentToken, authenticator);

  requests.length = 0;
  security.length = 0;

  return {
    home: temporaryDirectory.path,
    url: server.url,
    origin: server.origin,
    dbPath,
    authenticator,
    requests,
    security,
    caller,
    admin,
    async createClient(name: string, redirectURIs: readonly string[]): Promise<string> {
      const created = await admin.clients.add(name, redirectURIs);

      return created.clientID;
    },
    countDaemonClients() {
      return daemon.countClients();
    },
    async restartDaemon(principals: ReadonlyMap<string, readonly string[]> | null = null) {
      await daemon.stop();

      daemon = await startTestDaemon(principals);
    },
    teardown,
  };
}
