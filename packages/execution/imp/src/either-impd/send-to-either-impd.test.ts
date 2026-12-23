import { expect, test } from 'bun:test';
import { waitFor } from '@zgeoff/testing';
import { startStubImpd } from '../test-utils/start-stub-impd';
import { sendToEitherImpd } from './send-to-either-impd';

test.each([
  ['imps/destroy', 'imps/remove'],
  ['grants/delete', 'grants/remove'],
  ['grants/details', 'grants/list'],
])('it sends %s again as %s, whole, to an impd that no longer knows it', async (today, next) => {
  const impd = startStubImpd({ [next]: [Response.json({ json: 'done' })] });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/${today}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer stub-token' },
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.json()).resolves.toStrictEqual({ json: 'done' });

  expect(impd.calls).toStrictEqual([
    { procedure: today, body: { json: { name: 'box' } }, authorization: 'Bearer stub-token' },
    { procedure: next, body: { json: { name: 'box' } }, authorization: 'Bearer stub-token' },
  ]);
});

test('it sends a renamed call once to an impd that still knows it', async () => {
  const impd = startStubImpd({ 'imps/destroy': [Response.json({ json: {} })] });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/destroy`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.json()).resolves.toStrictEqual({ json: {} });

  expect(answer.status).toBe(200);

  expect(impd.calls).toStrictEqual([
    { procedure: 'imps/destroy', body: { json: { name: 'box' } }, authorization: null },
  ]);
});

test('it passes on a NOT_FOUND refusal of a renamed call without a second call', async () => {
  const refusal = {
    json: {
      defined: true,
      code: 'NOT_FOUND',
      message: 'imp box not found',
      data: { kind: 'imp', name: 'box' },
    },
  };

  const impd = startStubImpd({
    'imps/destroy': [Response.json(refusal, { status: 404 })],
    'imps/remove': [Response.json({ json: {} })],
  });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/destroy`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.json()).resolves.toStrictEqual(refusal);

  expect(answer.status).toBe(404);
  expect(impd.calls.map((call) => call.procedure)).toStrictEqual(['imps/destroy']);
});

test("it passes on a proxy's 404 of a renamed call without a second call", async () => {
  const impd = startStubImpd({
    'imps/destroy': [new Response('<h1>Not found</h1>', { status: 404 })],
    'imps/remove': [Response.json({ json: {} })],
  });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/destroy`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.text()).resolves.toBe('<h1>Not found</h1>');

  expect(answer.status).toBe(404);
  expect(impd.calls.map((call) => call.procedure)).toStrictEqual(['imps/destroy']);
});

test('it passes on an answer to a create that is no JSON', async () => {
  const impd = startStubImpd({ 'imps/create': [new Response('<h1>Sign in</h1>')] });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/create`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.text()).resolves.toBe('<h1>Sign in</h1>');
});

test('it passes on the unknown-procedure answer of a call that keeps its name', async () => {
  const impd = startStubImpd({});

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/sleep`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.text()).resolves.toBe('not found');

  expect(answer.status).toBe(404);
  expect(impd.calls.map((call) => call.procedure)).toStrictEqual(['imps/sleep']);
});

test('it ends a call sent again under its new name when the caller aborts', async () => {
  const unanswered = Promise.withResolvers<Response>();
  const impd = startStubImpd({ 'imps/remove': [unanswered.promise] });

  const caller = new AbortController();

  const call = sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/destroy`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
      signal: caller.signal,
    }),
  );

  await waitFor(() => {
    expect(impd.calls).toHaveLength(2);
  });

  caller.abort();

  await expect(call).rejects.toMatchObject({ name: 'AbortError' });
});

test('it passes on the imp that a create answers', async () => {
  const imp = { json: { id: 'imp-1', name: 'box', kind: 'user', state: 'running' } };
  const impd = startStubImpd({ 'imps/create': [Response.json(imp)] });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/create`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.json()).resolves.toStrictEqual(imp);

  expect(impd.calls.map((call) => call.procedure)).toStrictEqual(['imps/create']);
});

test('it answers a create that impd goes on with after two waits with the imp it made', async () => {
  const imp = { json: { id: 'imp-1', name: 'box', kind: 'user', state: 'running' } };
  const operation = { id: 'op-1', kind: 'imp.create', impId: 'imp-1', error: null };

  const impd = startStubImpd({
    'imps/create': [Response.json({ json: { ...operation, state: 'queued' } })],
    'operations/wait': [
      Response.json({ json: { ...operation, state: 'running' } }),
      Response.json({ json: { ...operation, state: 'succeeded' } }),
    ],
    'imps/get': [Response.json(imp)],
  });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer stub-token' },
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.json()).resolves.toStrictEqual(imp);

  expect(impd.calls).toStrictEqual([
    {
      procedure: 'imps/create',
      body: { json: { name: 'box' } },
      authorization: 'Bearer stub-token',
    },
    {
      procedure: 'operations/wait',
      body: { json: { id: 'op-1' } },
      authorization: 'Bearer stub-token',
    },
    {
      procedure: 'operations/wait',
      body: { json: { id: 'op-1' } },
      authorization: 'Bearer stub-token',
    },
    {
      procedure: 'imps/get',
      body: { json: { name: 'imp-1' } },
      authorization: 'Bearer stub-token',
    },
  ]);
});

test.each([
  [
    'failed',
    { code: 'RAM_BUDGET_EXCEEDED', message: 'not enough RAM' },
    { code: 'RAM_BUDGET_EXCEEDED', message: 'not enough RAM' },
  ],
  ['cancelled', null, { code: 'cancelled', message: 'operation op-1 ended cancelled' }],
])('it refuses a create whose operation ended %s', async (state, error, refusal) => {
  const operation = { id: 'op-1', kind: 'imp.create', impId: null };

  const impd = startStubImpd({
    'imps/create': [Response.json({ json: { ...operation, state: 'queued', error: null } })],
    'operations/wait': [Response.json({ json: { ...operation, state, error } })],
  });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/create`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.json()).resolves.toStrictEqual({ json: { defined: false, ...refusal } });

  expect(answer.status).toBe(500);
});

test('it answers a create whose wait impd refuses with that refusal', async () => {
  const refusal = { json: { defined: true, code: 'SERVICE_UNAVAILABLE', message: 'stopping' } };

  const impd = startStubImpd({
    'imps/create': [
      Response.json({
        json: {
          id: 'op-1',
          kind: 'imp.create',
          impId: 'imp-1',
          state: 'queued',
          error: null,
        },
      }),
    ],
    'operations/wait': [Response.json(refusal, { status: 503 })],
  });

  const answer = await sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/create`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
    }),
  );

  await expect(answer.json()).resolves.toStrictEqual(refusal);

  expect(answer.status).toBe(503);
});

test('it ends a create that waits for its imp when the caller aborts', async () => {
  const unanswered = Promise.withResolvers<Response>();

  const impd = startStubImpd({
    'imps/create': [
      Response.json({
        json: {
          id: 'op-1',
          kind: 'imp.create',
          impId: 'imp-1',
          state: 'queued',
          error: null,
        },
      }),
    ],
    'operations/wait': [unanswered.promise],
  });

  const caller = new AbortController();

  const create = sendToEitherImpd(
    new Request(`${impd.url}/rpc/imps/create`, {
      method: 'POST',
      body: JSON.stringify({ json: { name: 'box' } }),
      signal: caller.signal,
    }),
  );

  await waitFor(() => {
    expect(impd.calls).toHaveLength(2);
  });

  caller.abort();

  await expect(create).rejects.toMatchObject({ name: 'AbortError' });
});
