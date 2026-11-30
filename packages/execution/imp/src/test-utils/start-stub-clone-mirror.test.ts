import { expect, test } from 'bun:test';
import { createCloneSource } from '../provider/create-clone-source';
import { startStubCloneMirror } from './start-stub-clone-mirror';

test('it answers each request through the given answer and records it', async () => {
  const stub = startStubCloneMirror(() =>
    Promise.resolve({ ok: false, reason: 'no copy of that repo' }),
  );

  const answer = await createCloneSource({ socket: stub.socket })({
    url: 'https://github.com/example-org/widgets',
    ref: 'main',
  });

  expect(answer).toStrictEqual({ ok: false, reason: 'no copy of that repo' });

  expect(stub.requests).toStrictEqual([
    { url: 'https://github.com/example-org/widgets', ref: 'main' },
  ]);
});
