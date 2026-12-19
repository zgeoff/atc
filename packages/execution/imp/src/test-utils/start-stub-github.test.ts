import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { startStubGitHub } from './start-stub-github';

async function setupTest() {
  const github = await startStubGitHub();

  const text = readFileSync(github.upstreamsPath, 'utf8');

  const upstreams = z
    .object({ ca: z.string(), upstreams: z.object({ 'api.github.com': z.string() }) })
    .parse(JSON.parse(text));

  return { origin: upstreams.upstreams['api.github.com'], ca: upstreams.ca };
}

test('it mints an installation token for the repos a request names, at the upstream its file gives', async () => {
  const ctx = await setupTest();

  await fetch(`${ctx.origin}/users/acme/installation`, { tls: { ca: ctx.ca } });

  const response = await fetch(`${ctx.origin}/app/installations/1/access_tokens`, {
    method: 'POST',
    body: JSON.stringify({ repositories: ['widgets'] }),
    tls: { ca: ctx.ca },
  });

  expect({ status: response.status, body: await response.json() }).toStrictEqual({
    status: 201,
    body: {
      token: 'ghs_stub',
      expires_at: expect.any(String),
      repositories: [{ name: 'widgets', full_name: 'acme/widgets', id: 1 }],
    },
  });
});

test('it answers the App a key signs for', async () => {
  const ctx = await setupTest();
  const response = await fetch(`${ctx.origin}/app`, { tls: { ca: ctx.ca } });

  expect({ status: response.status, body: await response.json() }).toStrictEqual({
    status: 200,
    body: { id: 1, slug: 'atc-stub' },
  });
});

test('it mints a token for the repos of the account whose installation was looked up', async () => {
  const ctx = await setupTest();

  await fetch(`${ctx.origin}/users/acme/installation`, { tls: { ca: ctx.ca } });

  const installation = await fetch(`${ctx.origin}/users/gizmo-co/installation`, {
    tls: { ca: ctx.ca },
  });

  const response = await fetch(`${ctx.origin}/app/installations/2/access_tokens`, {
    method: 'POST',
    body: JSON.stringify({ repositories: ['gadgets'] }),
    tls: { ca: ctx.ca },
  });

  expect({ installation: await installation.json(), token: await response.json() }).toStrictEqual({
    installation: { id: 2, account: { login: 'gizmo-co' } },
    token: {
      token: 'ghs_stub',
      expires_at: expect.any(String),
      repositories: [{ name: 'gadgets', full_name: 'gizmo-co/gadgets', id: 1 }],
    },
  });
});

test('it answers 404 for a token of an installation no lookup made', async () => {
  const ctx = await setupTest();

  const response = await fetch(`${ctx.origin}/app/installations/42/access_tokens`, {
    method: 'POST',
    body: JSON.stringify({ repositories: ['widgets'] }),
    tls: { ca: ctx.ca },
  });

  expect(response.status).toBe(404);
});

test('it answers 404 for any other GitHub call', async () => {
  const ctx = await setupTest();

  const response = await fetch(`${ctx.origin}/user`, {
    tls: { ca: ctx.ca },
  });

  expect(response.status).toBe(404);
});
