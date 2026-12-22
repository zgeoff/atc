import { expect, onTestFinished, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { resolvePaths } from '@atc/config';
import { readJSONRecord } from '@atc/core/test-utils/read-json-record';
import type { OAuthClientID, PasskeyID } from '@atc/mcp';
import { toTagged } from '@zgeoff/std';
import { setupMCPHTTP } from './setup-mcp-http';

test("it enrolls the owner's passkey on the authenticator it returns", async () => {
  const server = await setupMCPHTTP();
  const passkeys = await server.admin.passkeys.list();

  expect(passkeys).toStrictEqual([
    {
      id: toTagged<PasskeyID>(server.authenticator.credentialID),
      createdAt: expect.toBeString(),
      lastUsedAt: null,
    },
  ]);
});

test('it collects a request line for each request the server answers', async () => {
  const server = await setupMCPHTTP();

  await fetch(`${server.url}/.well-known/oauth-protected-resource/mcp`);

  expect(server.requests).toIncludeSameMembers([
    expect.stringMatching(/^GET \/\.well-known\/oauth-protected-resource\/mcp 200 \d+ms$/u),
  ]);
});

test('it keeps the authorization database where atc keeps it under the home directory', async () => {
  const server = await setupMCPHTTP();

  expect(server.dbPath).toBe(resolvePaths({ HOME: server.home }).mcpAuthDBFile);
  expect(existsSync(server.dbPath)).toBeTrue();
});

test('it adds a client the store lists under its name and redirect URIs', async () => {
  const server = await setupMCPHTTP();
  const clientID = await server.createClient('dots', ['https://dots.example/cb']);
  const clients = await server.admin.clients.list();

  expect(clients).toStrictEqual([
    {
      clientID: toTagged<OAuthClientID>(clientID),
      name: 'dots',
      redirectURIs: ['https://dots.example/cb'],
      createdAt: expect.toBeString(),
    },
  ]);
});

test('it serves a request whose Host header is a host it is told to allow', async () => {
  const server = await setupMCPHTTP({ allowedHosts: ['pc.tailnet.example'] });

  const answered = await fetch(`${server.url}/.well-known/oauth-protected-resource/mcp`, {
    headers: { host: 'pc.tailnet.example' },
  });

  expect(answered.status).toBe(200);
});

test('it refuses a request whose Host header is a host it is not told to allow', async () => {
  const server = await setupMCPHTTP();

  const answered = await fetch(`${server.url}/.well-known/oauth-protected-resource/mcp`, {
    headers: { host: 'pc.tailnet.example' },
  });

  expect(answered.status).toBe(403);
});

test('it counts no daemon connections before the caller sends a request', async () => {
  const server = await setupMCPHTTP();

  expect(server.countDaemonClients()).toBe(0);
});

test('it counts the daemon connections the caller holds open', async () => {
  const server = await setupMCPHTTP();

  await server.caller.sendRequest('session.list');

  expect(server.countDaemonClients()).toBe(1);
});

test('it restarts the daemon with none of the old daemon connections', async () => {
  const server = await setupMCPHTTP();

  await server.caller.sendRequest('session.list');
  await server.restartDaemon();

  expect(server.countDaemonClients()).toBe(0);
});

test('it serves the caller from the restarted daemon on the same socket', async () => {
  const server = await setupMCPHTTP();

  await server.restartDaemon();

  const listed = await server.caller.sendRequest('session.list');

  expect(listed).toStrictEqual({ sessions: [] });
  expect(server.countDaemonClients()).toBe(1);
});

test('it restarts the daemon under the principals it is given', async () => {
  const server = await setupMCPHTTP();

  await server.restartDaemon(new Map([['client-a', []]]));

  const listed = await server.caller.sendRequest(
    'agents.list',
    {},
    {
      id: 'client-a',
      name: 'Lantern Notes',
    },
  );

  expect(listed['targets']).toStrictEqual([]);
});

test('it reports the origin the server issues its tokens under', async () => {
  const server = await setupMCPHTTP();
  const answered = await fetch(`${server.url}/.well-known/oauth-authorization-server`);
  const metadata = await readJSONRecord(answered);

  expect(metadata['issuer']).toBe(server.origin);
});

test('it stops the server and removes its home once the test finishes without a teardown', async () => {
  const setup = await setupMCPHTTP();

  onTestFinished(async () => {
    await expect(fetch(setup.url)).rejects.toThrow();

    expect(existsSync(setup.home)).toBeFalse();
  });
});

test('it stops the server and removes its home once torn down', async () => {
  const setup = await setupMCPHTTP();

  await setup.teardown();

  await expect(fetch(setup.url)).rejects.toThrow();

  expect(existsSync(setup.home)).toBeFalse();
});
