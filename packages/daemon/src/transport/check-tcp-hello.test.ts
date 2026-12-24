import { expect, mock, test } from 'bun:test';
import { PROTOCOL_V } from '@atc/protocol/wire';
import { toSessionID } from '@atcx/contract';
import { CONTRACT_MAJOR } from '@atcx/contract/light';
import { checkTCPHello } from './check-tcp-hello';
import type { TCPPeer } from './tcp-peer';

function setupTest() {
  return { recordRefusedPrincipal: mock<TCPPeer['recordRefusedPrincipal']>() };
}

test('it accepts a handshake with a held token and a listed principal', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        principal: 'ci',
        session: 's-1',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: (principal) => principal === 'ci',
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: true,
    fingerprint: 'fp-1',
    principal: 'ci',
    viewer: null,
    session: toSessionID('s-1'),
    client: 'remote-tui',
  });
});

test('it accepts a handshake that binds a listed viewer beside a listed principal', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        principal: 'ci',
        viewer: 'panel',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: (principal) => ['ci', 'panel'].includes(principal),
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: true,
    fingerprint: 'fp-1',
    principal: 'ci',
    viewer: 'panel',
    session: null,
    client: 'remote-tui',
  });
});

test('it refuses a viewer the config does not list and records the refusal', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        principal: 'ci',
        viewer: 'guest',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: (principal) => principal === 'ci',
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: false,
    code: 'unauthorized',
    message: "principal 'guest' is not listed in principals",
  });

  expect(ctx.recordRefusedPrincipal).toHaveBeenCalledOnce();
});

test('it refuses a viewer without a principal', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        viewer: 'panel',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: (principal) => principal === 'panel',
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: false,
    code: 'bad_args',
    message: 'daemon.hello viewer needs a principal',
  });
});

test('it refuses a handshake that carries a field it does not know', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        principal: 'ci',
        lens: 'wide',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: (principal) => principal === 'ci',
      build: '1.2.3',
    },
  );

  expect(hello).toMatchObject({ ok: false, code: 'bad_args' });
});

test('it refuses a handshake whose token the listener does not hold', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: { client: 'remote-tui', auth: { scheme: 'bearer', token: 't-wrong' } },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve(null),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: () => true,
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: false,
    code: 'unauthorized',
    message: 'daemon.hello over TCP needs a valid bearer token',
  });
});

test('it checks no token for a handshake whose auth is not a bearer token', async () => {
  const ctx = setupTest();
  const verifyHandshake = mock<TCPPeer['verifyHandshake']>(() => Promise.resolve(null));

  await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: { client: 'remote-tui', auth: { scheme: 'basic', token: 't-good' } },
    },
    {
      tcp: { verifyHandshake, recordRefusedPrincipal: ctx.recordRefusedPrincipal },
      hasListedPrincipal: () => true,
      build: '1.2.3',
    },
  );

  expect(verifyHandshake).toHaveBeenCalledExactlyOnceWith(null);
});

test('it refuses a principal the config does not list and records the refusal', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        principal: 'guest',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: (principal) => principal === 'ci',
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: false,
    code: 'unauthorized',
    message: "principal 'guest' is not listed in principals",
  });

  expect(ctx.recordRefusedPrincipal).toHaveBeenCalledOnce();
});

test('it refuses a handshake whose fields do not parse', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        principal: '',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: () => true,
      build: '1.2.3',
    },
  );

  expect(hello).toMatchObject({ ok: false, code: 'bad_args' });
});

test('it refuses a handshake on another protocol version', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V + 1,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: () => true,
      build: '1.2.3',
    },
  );

  expect(hello).toMatchObject({ ok: false, code: 'protocol_mismatch' });
});

test('it accepts a handshake for a listed principal whose ID holds a colon', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: {
        client: 'remote-tui',
        major: CONTRACT_MAJOR,
        principal: 'service:ci-bot',
        auth: { scheme: 'bearer', token: 't-good' },
      },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: (principal) => principal === 'service:ci-bot',
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: true,
    fingerprint: 'fp-1',
    principal: 'service:ci-bot',
    viewer: null,
    session: null,
    client: 'remote-tui',
  });
});

test.each<[string, Record<string, unknown>]>([
  ['no major', { client: 'remote-tui' }],
  ['another major', { client: 'remote-tui', major: CONTRACT_MAJOR + 1 }],
])('it refuses a handshake with %s and names the daemon major', async (_label, params) => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: { ...params, auth: { scheme: 'bearer', token: 't-good' } },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve('fp-1'),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: () => true,
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: false,
    code: 'protocol_mismatch',
    message: expect.stringContaining(`daemon 1.2.3 speaks contract major ${CONTRACT_MAJOR}`),
    data: { daemonProtocol: PROTOCOL_V, daemonMajor: CONTRACT_MAJOR },
  });
});

test('it gives a handshake with a bad token and no major the token refusal with no data', async () => {
  const ctx = setupTest();

  const hello = await checkTCPHello(
    {
      version: PROTOCOL_V,
      id: 1,
      method: 'daemon.hello',
      params: { client: 'remote-tui', auth: { scheme: 'bearer', token: 't-wrong' } },
    },
    {
      tcp: {
        verifyHandshake: () => Promise.resolve(null),
        recordRefusedPrincipal: ctx.recordRefusedPrincipal,
      },
      hasListedPrincipal: () => true,
      build: '1.2.3',
    },
  );

  expect(hello).toStrictEqual({
    ok: false,
    code: 'unauthorized',
    message: 'daemon.hello over TCP needs a valid bearer token',
  });
});
