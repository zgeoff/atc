import { expect, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { $ } from 'bun';
import { startGitHTTPServer } from './start-git-http-server';

async function setupTest() {
  const fixture = await createGitFixture({ prefix: 'atc-git-http-' });

  return { directory: fixture.directory, env: { ...fixture.env, GIT_TERMINAL_PROMPT: '0' } };
}

test('it clones a served repository for a client that authenticates and records the header', async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(ctx.directory, ctx.env);

  const url = new URL('upstream.git', server.url);

  url.username = 'x-access-token';
  url.password = 'fixture-not-a-secret';

  const clone = await $`git clone --quiet ${url.href} ${join(ctx.directory, 'clone')}`
    .env(ctx.env)
    .nothrow()
    .quiet();

  expect(clone.exitCode).toBe(0);
  expect(server.authorizations).not.toBeEmpty();

  expect(server.authorizations).toSatisfyAll(
    (header: string) =>
      header === `Basic ${Buffer.from('x-access-token:fixture-not-a-secret').toString('base64')}`,
  );
});

test('it serves a client that sends no credential when it is open', async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(ctx.directory, ctx.env, { open: true });

  const clone =
    await $`git clone --quiet ${`${server.url}upstream.git`} ${join(ctx.directory, 'c')}`
      .env(ctx.env)
      .nothrow()
      .quiet();

  expect(clone.exitCode).toBe(0);
  expect(server.authorizations).toStrictEqual([]);
  expect(server.requests).toContain('/upstream.git/info/refs?service=git-upload-pack');
});

test('it refuses a client that does not authenticate', async () => {
  const ctx = await setupTest();

  const server = startGitHTTPServer(ctx.directory, ctx.env);

  const clone =
    await $`git clone --quiet ${`${server.url}upstream.git`} ${join(ctx.directory, 'c')}`
      .env(ctx.env)
      .nothrow()
      .quiet();

  expect(clone.exitCode).not.toBe(0);
  expect(server.authorizations).toStrictEqual([]);
});

test('it holds an authenticated request for the delay it is given', async () => {
  const ctx = await setupTest();

  const release = Promise.withResolvers<void>();
  const waits: number[] = [];

  const server = startGitHTTPServer(ctx.directory, ctx.env, {
    delayMs: 400,
    wait: (delayMs) => {
      waits.push(delayMs);

      return release.promise;
    },
  });

  const url = new URL('upstream.git', server.url);

  url.username = 'x-access-token';
  url.password = 'fixture-not-a-secret';

  const listing = Bun.spawn(['git', 'ls-remote', url.href], {
    env: ctx.env,
    stdout: 'ignore',
    stderr: 'ignore',
  });

  registerTestCleanup(async () => {
    listing.kill();

    await listing.exited;
  });

  await waitFor(() => {
    expect(waits).not.toBeEmpty();
  });

  const whileHeld = await Promise.race([listing.exited, Promise.resolve('held')]);

  expect(whileHeld).toBe('held');
  expect(waits).toStrictEqual([400]);
});

test('it serves a held request once its delay is over', async () => {
  const ctx = await setupTest();

  const release = Promise.withResolvers<void>();
  const waits: number[] = [];

  const server = startGitHTTPServer(ctx.directory, ctx.env, {
    delayMs: 400,
    wait: (delayMs) => {
      waits.push(delayMs);

      return release.promise;
    },
  });

  const url = new URL('upstream.git', server.url);

  url.username = 'x-access-token';
  url.password = 'fixture-not-a-secret';

  const listing = Bun.spawn(['git', 'ls-remote', url.href], {
    env: ctx.env,
    stdout: 'ignore',
    stderr: 'ignore',
  });

  registerTestCleanup(async () => {
    listing.kill();

    await listing.exited;
  });

  await waitFor(() => {
    expect(waits).not.toBeEmpty();
  });

  release.resolve();

  const exitCode = await listing.exited;

  expect(exitCode).toBe(0);
});

test('it calls back once for each authenticated request', async () => {
  const ctx = await setupTest();

  let calls = 0;

  const hooked = startGitHTTPServer(ctx.directory, ctx.env, {
    onRequest: () => {
      calls += 1;
    },
  });

  const url = new URL('upstream.git', hooked.url);

  url.username = 'x-access-token';
  url.password = 'fixture-not-a-secret';

  const listed = await $`git ls-remote ${url.href}`.env(ctx.env).nothrow().quiet();

  expect(listed.exitCode).toBe(0);
  expect(hooked.authorizations).not.toBeEmpty();
  expect(hooked.authorizations).toHaveLength(calls);
});

test('it holds a request while the callback is still pending', async () => {
  const ctx = await setupTest();

  const entered = Promise.withResolvers<null>();
  const gate = Promise.withResolvers<null>();
  const waits = [gate.promise];

  const hooked = startGitHTTPServer(ctx.directory, ctx.env, {
    onRequest: async () => {
      entered.resolve(null);

      await waits.shift();
    },
  });

  const url = `${hooked.url}upstream.git/info/refs?service=git-upload-pack`;
  const headers = { authorization: `Basic ${Buffer.from('atc:fixture').toString('base64')}` };
  const first = fetch(url, { headers });
  const firstSettled = Promise.allSettled([first]);

  // Cleanups run in reverse order of registration, so the gate opens before the server stops.
  // Stopping the server with a request still held would leave that request hanging.
  registerTestCleanup(async () => {
    gate.resolve(null);

    await firstSettled;
  });

  await entered.promise;

  const later = await fetch(url, { headers });

  expect(later.status).toBe(200);
  expect(Bun.peek.status(first)).toBe('pending');
});

test('it answers a held request once the callback resolves', async () => {
  const ctx = await setupTest();

  const entered = Promise.withResolvers<null>();
  const gate = Promise.withResolvers<null>();

  const hooked = startGitHTTPServer(ctx.directory, ctx.env, {
    onRequest: async () => {
      entered.resolve(null);

      await gate.promise;
    },
  });

  const response = fetch(`${hooked.url}upstream.git/info/refs?service=git-upload-pack`, {
    headers: { authorization: `Basic ${Buffer.from('atc:fixture').toString('base64')}` },
  });

  await entered.promise;

  gate.resolve(null);

  const answer = await response;

  expect(answer.status).toBe(200);
});

test('it stops serving once the test finishes without a stop', () => {
  const server = startGitHTTPServer(import.meta.dir, {});

  onTestFinished(async () => {
    await expect(fetch(server.url)).rejects.toThrow();
  });
});

test('it stops serving once stopped', async () => {
  const server = startGitHTTPServer(import.meta.dir, {});

  await server.stop();

  await expect(fetch(server.url)).rejects.toThrow();
});
