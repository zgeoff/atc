import { expect, setSystemTime, test } from 'bun:test';
import type { StreamClient } from '@wringer/stream';
import { registerTestCleanup } from '@zgeoff/testing';
import { readSessionEvents } from './read-session-events.ts';

function setupTest(
  reads: readonly (readonly string[])[],
  clock: 'still' | 'runs-out',
): StreamClient {
  registerTestCleanup(() => {
    setSystemTime();
  });

  let index = 0;

  return {
    read: (request) => {
      const lines = reads[Math.min(index, reads.length - 1)] ?? [];

      index += 1;

      if (clock === 'runs-out') {
        setSystemTime(Date.now() + 6000);
      }

      return Promise.resolve({
        name: request.name,
        records: lines.map((line) => ({ at: '2026-01-01T00:00:00.000Z', line })),
        cursor: lines.length,
        more: false,
      });
    },
  };
}

test('it keeps reading until the stream holds the session exit, then gives the events', async () => {
  const started = [
    JSON.stringify({
      ev: 'SessionAdded',
      version: 1,
      session: { name: 'wv-plum', state: 'working' },
    }),
    JSON.stringify({
      ev: 'SessionState',
      version: 1,
      session: { name: 'wv-plum', state: 'blocked' },
    }),
  ];

  const stream = setupTest(
    [
      started,
      started,
      started,
      [
        ...started,
        JSON.stringify({
          ev: 'SessionState',
          version: 1,
          session: { name: 'wv-plum', state: 'exited' },
        }),
      ],
    ],
    'still',
  );

  const result = await readSessionEvents(stream, 'wv-plum');

  expect(result).toStrictEqual({
    events: [
      { ev: 'SessionAdded', state: 'working' },
      { ev: 'SessionState', state: 'blocked' },
      { ev: 'SessionState', state: 'exited' },
    ],
  });
});

test('it gives the events it has once its wait runs out with no exit in the stream', async () => {
  const stream = setupTest(
    [
      [
        JSON.stringify({
          ev: 'SessionAdded',
          version: 1,
          session: { name: 'wv-plum', state: 'working' },
        }),
      ],
    ],
    'runs-out',
  );

  const result = await readSessionEvents(stream, 'wv-plum');

  expect(result).toStrictEqual({
    events: [{ ev: 'SessionAdded', state: 'working' }],
  });
});
