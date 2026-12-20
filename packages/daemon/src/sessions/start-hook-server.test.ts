import { expect, test } from 'bun:test';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { HookEvent } from '@atc/protocol/session';
import { toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { startHookServer } from './start-hook-server';

function setupTest() {
  const directory = createTempDir('atc-hook-server-');
  const path = join(directory.path, 'reporter.sock');
  const events: HookEvent[] = [];

  const server = startHookServer((event) => {
    events.push(event);
  }, path);

  registerTestCleanup(() => {
    server.stop(true);
  });

  return {
    events,
    connect: () => {
      const socket = createConnection(path);

      registerTestCleanup(() => {
        socket.destroy();
      });

      return socket;
    },
  };
}

test('it reads each line of a connection as a hook event', async () => {
  const ctx = setupTest();
  const socket = ctx.connect();
  const first = JSON.stringify({ atcId: 's-1', event: 'Stop', payload: {} });
  const second = JSON.stringify({ atcId: 's-1', event: 'Notification', payload: {} });

  socket.write(`${first}\n${second}\n`);

  await waitFor(() => {
    expect(ctx.events).toStrictEqual([
      { atcId: toSessionID('s-1'), event: 'Stop', payload: {} },
      { atcId: toSessionID('s-1'), event: 'Notification', payload: {} },
    ]);
  });
});
