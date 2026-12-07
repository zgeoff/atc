import { expect, onTestFinished, test } from 'bun:test';
import { linkSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubCloneMirror } from '../test-utils/start-stub-clone-mirror';
import { makeCloneSource } from './make-clone-source';

function setupTest() {
  return {
    request: {
      url: 'https://github.com/example-org/widgets',
      ref: 'main',
      sha: '68f947421a1b2c3d4e5f60718293a4b5c6d7e8f9',
    },
    clock: createFakeClock(),
    directory: createTempDir('atc-clone-source-').path,
  };
}

test('it returns the source the mirror service names, and passes it the request', async () => {
  const ctx = setupTest();

  const source = {
    ok: true,
    url: 'git://169.254.77.1:9418/example-org/widgets.git',
    sha: '68f947421a1b2c3d4e5f60718293a4b5c6d7e8f9',
    branch: 'main',
  } as const;

  const stub = startStubCloneMirror(() => Promise.resolve(source));

  const answer = await makeCloneSource({ socket: stub.socket })(ctx.request);

  expect(answer).toStrictEqual(source);
  expect(stub.requests).toStrictEqual([ctx.request]);
});

test("it returns the service's refusal as no source, with the service's reason", async () => {
  const ctx = setupTest();

  const stub = startStubCloneMirror(() =>
    Promise.resolve({ ok: false, reason: 'the mirror holds no copy of that repo' }),
  );

  const answer = await makeCloneSource({ socket: stub.socket })(ctx.request);

  expect(answer).toStrictEqual({ ok: false, reason: 'the mirror holds no copy of that repo' });
});

test('it gives up on a service that has not answered after the limit', async () => {
  const ctx = setupTest();
  const stub = startStubCloneMirror(() => Promise.withResolvers<never>().promise);
  const pending = makeCloneSource({ socket: stub.socket, clock: ctx.clock })(ctx.request);

  await waitFor(() => {
    expect(stub.requests).toHaveLength(1);
  });

  ctx.clock.advance(9999);

  expect(ctx.clock.countPending()).toBe(1);

  ctx.clock.advance(1);

  const answer = await pending;

  expect(answer).toStrictEqual({
    ok: false,
    reason: 'the mirror service took over 10000 ms',
  });
});

test('it returns no source when nothing listens on the socket', async () => {
  const ctx = setupTest();

  const answer = await makeCloneSource({ socket: join(ctx.directory, 'missing.sock') })(
    ctx.request,
  );

  expect(answer).toMatchObject({
    ok: false,
    reason: expect.stringContaining('the mirror service failed'),
  });
});

test('it returns no source when a socket file exists and nothing listens on it', async () => {
  const ctx = setupTest();
  const stub = startStubCloneMirror(() => Promise.resolve({ ok: false, reason: 'unused' }));
  const stale = `${stub.socket}.stale`;

  // Stopping the stub removes its socket file, but a second link to it stays behind, with no listener.
  linkSync(stub.socket, stale);

  await stub.stop();

  const answer = await makeCloneSource({ socket: stale })(ctx.request);

  expect(answer).toMatchObject({
    ok: false,
    reason: expect.stringContaining('the mirror service failed'),
  });
});

test.each([
  [
    'an error body of oRPC 1',
    500,
    '{"json":{"defined":false,"code":"INTERNAL_SERVER_ERROR","status":500,"message":"Internal server error"}}',
  ],
  [
    'an answer that is no clone source',
    200,
    '{"json":{"clone":"git://169.254.77.1:9418/widgets"}}',
  ],
  ['a body that is no oRPC answer', 200, '{"mirror":"ready"}'],
  ['a body that is no JSON', 200, 'ready'],
])('it returns no source when the mirror service answers with %s', async (_label, status, body) => {
  const ctx = setupTest();
  const socket = join(ctx.directory, 'rpc.sock');

  const server = Bun.serve({
    unix: socket,
    fetch: () => new Response(body, { status, headers: { 'content-type': 'application/json' } }),
  });

  onTestFinished(async () => {
    await server.stop(true);
  });

  const answer = await makeCloneSource({ socket })(ctx.request);

  expect(answer).toMatchObject({
    ok: false,
    reason: expect.stringContaining('the mirror service failed'),
  });
});
