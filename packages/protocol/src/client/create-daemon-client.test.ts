import { expect, test } from 'bun:test';
import { startStubDaemon } from '@atcx/client/test-utils/start-stub-daemon';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createDaemonClient } from './create-daemon-client';

async function setupTest() {
  const daemon = await startStubDaemon();

  registerTestCleanup(daemon.stop);

  const client = createDaemonClient(daemon.path);

  registerTestCleanup(() => {
    client.stop();
  });

  return { daemon, client };
}

test('it closes the connection when an event handler throws', async () => {
  const ctx = await setupTest();

  const closed = Promise.withResolvers<void>();

  ctx.client.onEvent = () => {
    throw new Error('the handler cannot read this event');
  };

  ctx.client.onClose = closed.resolve;

  await ctx.client.sendHello('atc/test-build');

  await waitFor(() => {
    expect(ctx.daemon.openSubscriptions).toBe(1);
  });

  ctx.daemon.emit({ ev: 'SessionRemoved', sessionID: 's-1' });

  await closed.promise;

  expect(ctx.client.isClosed()).toBeTrue();
});
