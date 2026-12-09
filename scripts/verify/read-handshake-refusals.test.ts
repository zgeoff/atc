import { expect, setSystemTime, test } from 'bun:test';
import type { StreamClient } from '@wringer/stream';
import { registerTestCleanup } from '@zgeoff/testing';
import { readHandshakeRefusals } from './read-handshake-refusals.ts';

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

test('it keeps reading until the daemon stream holds a refusal, then gives the refusals', async () => {
  const stream = setupTest(
    [[], [], [], ['atc tcp event=handshake_refused peer=127.0.0.1 reason=unauthorized count=1']],
    'still',
  );

  const result = await readHandshakeRefusals(stream);

  expect(result).toStrictEqual({
    refusals: [{ peer: '127.0.0.1', reason: 'unauthorized' }],
  });
});

test('it gives no refusals once its wait runs out with none in the stream', async () => {
  const stream = setupTest([['atc tcp event=listening host=127.0.0.1 port=41877']], 'runs-out');

  const result = await readHandshakeRefusals(stream);

  expect(result).toStrictEqual({ refusals: [] });
});
