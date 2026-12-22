import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { claimDaemonLocks } from './claim-daemon-locks';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-claim-daemon-locks-');
  const runtimeDir = join(temporaryDirectory.path, 'runtime');
  const firstState = join(temporaryDirectory.path, 'first');
  const secondState = join(temporaryDirectory.path, 'second');

  mkdirSync(runtimeDir);
  mkdirSync(firstState);
  mkdirSync(secondState);

  return {
    firstState,
    secondState,
    clock: buildStubClock(0),
    sockets: {
      socketPath: join(runtimeDir, 'atc.sock'),
      reporterSocketPath: join(runtimeDir, 'reporter.sock'),
      eventsSocketPath: join(runtimeDir, 'events.sock'),
    },
  };
}

test('it refuses the sockets that a daemon with another state folder claimed', async () => {
  const ctx = setupTest();

  const first = await claimDaemonLocks({ ...ctx.sockets, stateDir: ctx.firstState }, ctx.clock);

  registerTestCleanup(first.dispose);

  const second = claimDaemonLocks({ ...ctx.sockets, stateDir: ctx.secondState }, ctx.clock);

  const refusal = expect(second).rejects.toMatchObject({
    code: 'daemon_locked',
    message: expect.toInclude(`already serves the socket ${ctx.sockets.socketPath}`),
  });

  await waitFor(() => {
    expect(ctx.clock.collectPending()).toStrictEqual([50]);
  });

  ctx.clock.advance(2000);

  await refusal;
});

test.each([
  ['socketPath' as const],
  ['reporterSocketPath' as const],
  ['eventsSocketPath' as const],
])('it refuses to start while a process that claimed no lock listens at %s', async (held) => {
  const ctx = setupTest();
  const listener = Bun.listen({ unix: ctx.sockets[held], socket: { data() {} } });

  registerTestCleanup(() => {
    listener.stop(true);
  });

  await expect(
    claimDaemonLocks({ ...ctx.sockets, stateDir: ctx.secondState }, ctx.clock),
  ).rejects.toMatchObject({ code: 'daemon_locked', message: expect.toInclude(ctx.sockets[held]) });
});

test('it releases the state folder when it refuses the sockets', async () => {
  const ctx = setupTest();
  const listener = Bun.listen({ unix: ctx.sockets.socketPath, socket: { data() {} } });

  registerTestCleanup(() => {
    listener.stop(true);
  });

  await expect(
    claimDaemonLocks({ ...ctx.sockets, stateDir: ctx.secondState }, ctx.clock),
  ).toReject();

  listener.stop(true);

  const claimed = await claimDaemonLocks({ ...ctx.sockets, stateDir: ctx.secondState }, ctx.clock);

  registerTestCleanup(claimed.dispose);

  expect(ctx.clock.collectPending()).toStrictEqual([]);
});

test('it claims both folders again once the daemon that held them released them', async () => {
  const ctx = setupTest();

  const first = await claimDaemonLocks({ ...ctx.sockets, stateDir: ctx.firstState }, ctx.clock);

  first.dispose();

  const second = await claimDaemonLocks({ ...ctx.sockets, stateDir: ctx.firstState }, ctx.clock);

  registerTestCleanup(second.dispose);

  expect(ctx.clock.collectPending()).toStrictEqual([]);
});
