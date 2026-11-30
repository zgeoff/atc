import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import { createTempDir } from '@zgeoff/testing/fs';
import { startStubCloneMirror } from '../test-utils/start-stub-clone-mirror';
import { CLONE_MIRROR_TIMEOUT_MS, createCloneSource } from './create-clone-source';

function setupTest() {
  return {
    request: { url: 'https://github.com/example-org/widgets', ref: 'main', sha: '68f947421' },
    clock: createFakeClock(),
    directory: createTempDir('atc-clone-source-').path,
  };
}

test('it returns the source the mirror service names, and passes it the request', async () => {
  const ctx = setupTest();

  const source = {
    ok: true,
    url: 'git://169.254.77.1:9418/example-org/widgets.git',
    sha: '68f947421',
    branch: 'main',
  } as const;

  const stub = startStubCloneMirror(() => Promise.resolve(source));

  const answer = await createCloneSource({ socket: stub.socket })(ctx.request);

  expect(answer).toStrictEqual(source);
  expect(stub.requests).toStrictEqual([ctx.request]);
});

test("it returns the service's refusal as no source, with the service's reason", async () => {
  const ctx = setupTest();

  const stub = startStubCloneMirror(() =>
    Promise.resolve({ ok: false, reason: 'the mirror holds no copy of that repo' }),
  );

  const answer = await createCloneSource({ socket: stub.socket })(ctx.request);

  expect(answer).toStrictEqual({ ok: false, reason: 'the mirror holds no copy of that repo' });
});

test('it gives up on a service that has not answered after the limit', async () => {
  const ctx = setupTest();
  const stub = startStubCloneMirror(() => Promise.withResolvers<never>().promise);
  const pending = createCloneSource({ socket: stub.socket, clock: ctx.clock })(ctx.request);

  await waitFor(() => {
    expect(stub.requests).toHaveLength(1);
  });

  ctx.clock.advance(CLONE_MIRROR_TIMEOUT_MS - 1);

  expect(ctx.clock.countPending()).toBe(1);

  ctx.clock.advance(1);

  const answer = await pending;

  expect(answer).toStrictEqual({
    ok: false,
    reason: `the mirror service took over ${CLONE_MIRROR_TIMEOUT_MS} ms`,
  });
});

test('it returns no source when nothing listens on the socket', async () => {
  const ctx = setupTest();

  const answer = await createCloneSource({ socket: join(ctx.directory, 'missing.sock') })(
    ctx.request,
  );

  expect(answer).toMatchObject({
    ok: false,
    reason: expect.stringContaining('the mirror service failed'),
  });
});
