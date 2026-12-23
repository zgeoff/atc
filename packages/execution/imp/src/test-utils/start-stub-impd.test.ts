import { expect, test } from 'bun:test';
import { startStubImpd } from './start-stub-impd';

test('it gives the answers of a procedure in order, then answers it as unknown', async () => {
  const impd = startStubImpd({
    'imps/get': [Response.json({ json: 'first' }), Response.json({ json: 'second' })],
  });

  const send = (): Promise<Response> =>
    fetch(`${impd.url}/rpc/imps/get`, { method: 'POST', body: '{}' });

  const first = await send();
  const second = await send();
  const third = await send();

  expect([await first.json(), await second.json()]).toStrictEqual([
    { json: 'first' },
    { json: 'second' },
  ]);

  expect({
    status: third.status,
    type: third.headers.get('content-type'),
    body: await third.text(),
  }).toStrictEqual({ status: 404, type: 'text/plain;charset=utf-8', body: 'not found' });
});

test('it records the procedure, body and token of each call', async () => {
  const impd = startStubImpd({ 'imps/get': [Response.json({ json: null })] });

  await fetch(`${impd.url}/rpc/imps/get`, {
    method: 'POST',
    headers: { authorization: 'Bearer stub-token' },
    body: JSON.stringify({ json: { name: 'box' } }),
  });

  expect(impd.calls).toStrictEqual([
    {
      procedure: 'imps/get',
      body: { json: { name: 'box' } },
      authorization: 'Bearer stub-token',
    },
  ]);
});
