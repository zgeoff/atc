import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createFleetRouter } from '@atc/fleet-api';
import { createDaemonClient } from '@atc/protocol/client';
import { LOCAL_FLEET_CONTRACT } from '@atcx/contract';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startMCPHTTPServer } from '../http/start-mcp-http-server';
import { createTransportCaller } from '../tools/create-transport-caller';
import { buildStubAuthenticator } from './build-stub-authenticator';
import { openTestAuthAdmin } from './open-test-auth-admin';
import { openTestAuthDatabase } from './open-test-auth-database';
import { runPasskeyEnrollment } from './run-passkey-enrollment';
import { runPasskeySignIn } from './run-passkey-sign-in';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-run-passkey-sign-in-');
  const dbPath = join(temporaryDirectory.path, 'mcp-auth.db');

  // Sign-in never reaches the daemon, so the caller points at a socket nothing
  // listens on and never dials it.
  const caller = createTransportCaller(
    join(temporaryDirectory.path, 'daemon.sock'),
    'atc/test-build',
    (path) => createDaemonClient(path),
  );

  registerTestCleanup(() => caller.stop());

  const server = await startMCPHTTPServer({
    caller,
    router: createFleetRouter({ caller, contract: LOCAL_FLEET_CONTRACT }),
    build: 'atc/test-build',
    host: '127.0.0.1',
    port: 0,
    publicURL: null,
    allowedHosts: [],
    trustForwardedFrom: [],
    dbPath,
    openAuthDatabase: openTestAuthDatabase,
    printRequest: () => {},
    printSecurity: () => {},
  });

  registerTestCleanup(() => server.stop());

  const store = await openTestAuthAdmin(dbPath);

  const authenticator = buildStubAuthenticator();
  const enrollment = { token: await store.admin.passkeys.createEnrollmentToken() };

  await runPasskeyEnrollment(server, enrollment.token, authenticator);

  return { url: server.url, origin: server.origin, authenticator, store };
}

test('it signs in for the request the login page belongs to and lands on its consent page', async () => {
  const ctx = await setupTest();
  const created = await ctx.store.admin.clients.add('dots', ['https://dots.example/cb']);

  const authorize = new URL(`${ctx.url}/oauth2/authorize`);

  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: created.clientID,
    redirect_uri: 'https://dots.example/cb',
    scope: 'read',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
  }).toString();

  const started = await fetch(authorize, { redirect: 'manual' });

  const login = new URL(started.headers.get('location') ?? '/', ctx.url);

  const signedIn = await runPasskeySignIn(ctx, login);

  expect(signedIn.status).toBe(302);
  expect(new URL(signedIn.headers.get('location') ?? '/').pathname).toBe('/consent');
});

test('it sends the ceremony values it is given in place of the honest ones', async () => {
  const ctx = await setupTest();
  const created = await ctx.store.admin.clients.add('dots', ['https://dots.example/cb']);

  const authorize = new URL(`${ctx.url}/oauth2/authorize`);

  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: created.clientID,
    redirect_uri: 'https://dots.example/cb',
    scope: 'read',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
  }).toString();

  const started = await fetch(authorize, { redirect: 'manual' });

  const login = new URL(started.headers.get('location') ?? '/', ctx.url);

  const signedIn = await runPasskeySignIn(ctx, login, { origin: 'https://elsewhere.example' });

  expect(signedIn.status).toBe(400);
});

test('it throws when the page holds no sign-in ceremony', async () => {
  const ctx = await setupTest();

  const signingIn = runPasskeySignIn(ctx, new URL(`${ctx.url}/login?client_id=unknown`));

  await expect(signingIn).rejects.toThrowWithMessage(Error, 'the page holds no passkey ceremony');
});
