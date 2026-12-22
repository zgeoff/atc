import { expect, test } from 'bun:test';
import { registerTestCleanup } from '@zgeoff/testing';
import { createSpritesApiPort } from '../port/create-sprites-api-port';
import { createGuestRecords } from './create-guest-records';

test('it leaves a stored session record as it is when the read before an update is cut short', async () => {
  const writes: string[] = [];

  const stored = Bun.gzipSync(
    JSON.stringify({ harness: { exec: 'exec-7', boot: 'boot-1' }, mux: null }),
  );

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      if (request.method === 'PUT') {
        writes.push(request.url);

        return new Response();
      }

      return new Response(stored.slice(0, -12), { headers: { 'content-encoding': 'gzip' } });
    },
  });

  registerTestCleanup(() => server.stop(true));

  const records = createGuestRecords(
    createSpritesApiPort({ apiURL: server.url.href, readToken: () => 'org/id/secret-token' }),
    '/srv/atc',
  );

  const updated = records.updateSessionRecord('atc-pear', 's-pear', (record) => ({
    ...record,
    mux: { exec: 'exec-8', boot: 'boot-1' },
  }));

  await expect(updated).rejects.toThrow('unexpected end of file');

  expect(writes).toStrictEqual([]);
});
