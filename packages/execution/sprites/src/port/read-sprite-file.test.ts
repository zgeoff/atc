import { expect, test } from 'bun:test';
import { registerTestCleanup } from '@zgeoff/testing';
import { readSpriteFile } from './read-sprite-file';

function setupTest(answer: () => Response) {
  const seen: string[] = [];

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);

      seen.push(`${url.pathname}${url.search} ${String(request.headers.get('authorization'))}`);

      return answer();
    },
  });

  registerTestCleanup(() => server.stop(true));

  return {
    seen,
    readFile: () =>
      readSpriteFile({
        apiURL: server.url.href,
        token: 'org/id/secret-token',
        sprite: 'atc-pear',
        path: '/srv/crate.json',
      }),
  };
}

test('it reads a file from the file endpoint with the bearer token', async () => {
  const ctx = setupTest(() => new Response('{"crate":4}'));

  const content = await ctx.readFile();

  expect(new TextDecoder().decode(content ?? undefined)).toBe('{"crate":4}');

  expect(ctx.seen).toStrictEqual([
    '/v1/sprites/atc-pear/fs/read?path=%2Fsrv%2Fcrate.json&workingDir=%2F Bearer org/id/secret-token',
  ]);
});

test('it reads a file that the API sent gzipped', async () => {
  const ctx = setupTest(
    () => new Response(Bun.gzipSync('{"crate":4}'), { headers: { 'content-encoding': 'gzip' } }),
  );

  const content = await ctx.readFile();

  expect(new TextDecoder().decode(content ?? undefined)).toBe('{"crate":4}');
});

test('it rejects a gzipped file that was cut short', async () => {
  const ctx = setupTest(
    () =>
      new Response(Bun.gzipSync('{"crate":4}').slice(0, -5), {
        headers: { 'content-encoding': 'gzip' },
      }),
  );

  await expect(ctx.readFile()).rejects.toThrow('unexpected end of file');
});

test('it rejects a file in an encoding that atc did not ask for', async () => {
  const ctx = setupTest(
    () => new Response('{"crate":4}', { headers: { 'content-encoding': 'br' } }),
  );

  await expect(ctx.readFile()).rejects.toMatchObject({
    name: 'SpritesApiError',
    message: 'the Sprites API sent a file as br, and atc asked for gzip',
  });
});

test.each([
  { answer: 'status 404', build: () => new Response('no such file', { status: 404 }) },
  {
    answer: 'status 404 and no code',
    build: () => Response.json({ error: 'missing' }, { status: 404 }),
  },
  {
    answer: 'the code ENOENT',
    build: () => Response.json({ error: 'missing', code: 'ENOENT' }, { status: 400 }),
  },
])('it reads a file the API answers with $answer as null', async (row) => {
  const ctx = setupTest(row.build);

  const content = await ctx.readFile();

  expect(content).toBeNull();
});

test.each([{ code: 'EACCES' }, { code: 13 }])(
  'it rejects a status 404 that names another file error, $code',
  async (row) => {
    const ctx = setupTest(() =>
      Response.json({ error: 'permission denied', code: row.code }, { status: 404 }),
    );

    await expect(ctx.readFile()).rejects.toMatchObject({ name: 'SpritesApiError', status: 404 });
  },
);

test('it rejects with the API status and a message that never holds the token', async () => {
  const ctx = setupTest(() => new Response('no entry for org/id/secret-token', { status: 502 }));

  await expect(ctx.readFile()).rejects.toMatchObject({
    name: 'SpritesApiError',
    status: 502,
    message: 'reading /srv/crate.json on sprite atc-pear failed: no entry for [token]',
  });
});
