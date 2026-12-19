import { expect, onTestFinished, test } from 'bun:test';
import { TEST_TOKEN, startTestImpd } from '@impz/testing';
import { createImpClientPort } from '../client/create-imp-client-port';
import { acquireSharedImpd } from '../test-utils/acquire-shared-impd';
import { createStubImpPort } from '../test-utils/create-stub-imp-port';
import { startStubGitHub } from '../test-utils/start-stub-github';
import { buildImpCredentialBroker } from './build-imp-credential-broker';

function setupTest() {
  const port = createStubImpPort();

  const broker = buildImpCredentialBroker(port, {
    impPrefix: 'atc-',
    getImpName: (hostKey) => `atc-${hostKey}`,
    readImp: (hostName) => port.readImp(hostName),
    createImp: (hostKey) => port.createImp({ name: `atc-${hostKey}` }),
    destroyImp: (hostKey) => port.destroyImp(`atc-${hostKey}`),
  });

  return { port, broker };
}

test('it reads the token as an identity whose host patterns are its imp patterns', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['glm'],
  });

  const identity = await ctx.broker.readIdentity();

  expect(identity).toStrictEqual({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });
});

test('it names the broker imp, with the impz step that renews a secret and the impd version to upgrade to', () => {
  const ctx = setupTest();

  expect(ctx.broker.describe.name).toBe('imp');

  expect(ctx.broker.describe.renewSecret?.('codex-chatgpt', 'oauth')).toBe(
    'run impz secret add codex-chatgpt --kind oauth ... --replace',
  );

  expect(ctx.broker.describe.upgrade).toBe('upgrade impd to 2.2.0 or later');
});

test('it reads an imp as a host with its id and name', async () => {
  const ctx = setupTest();

  const created = await ctx.broker.createHost('s1');
  const read = await ctx.broker.readHost('atc-s1');

  expect(read).toStrictEqual({ id: created.id, name: 'atc-s1' });
});

test('it reads each secret with its kind and rules', async () => {
  const ctx = setupTest();

  ctx.port.createSecret('glm', 'static', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const secrets = await ctx.broker.readSecrets();

  expect(secrets).toStrictEqual([
    {
      name: 'glm',
      kind: 'static',
      rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
    },
  ]);
});

test('it rejects a grant read on a missing imp as not found, keeping impd code', () => {
  const ctx = setupTest();

  expect(ctx.broker.readGrants('atc-s1')).rejects.toMatchObject({
    name: 'CredentialBrokerError',
    code: 'not_found',
    brokerCode: 'NOT_FOUND',
  });
});

test('it rejects a create under a name impd holds as refused, keeping impd code', async () => {
  const ctx = setupTest();

  await ctx.broker.createHost('s1');

  expect(ctx.broker.createHost('s1')).rejects.toMatchObject({
    code: 'refused',
    brokerCode: 'CONFLICT',
  });
});

test('it rejects a version check impd never answered as unreachable', () => {
  const ctx = setupTest();

  ctx.port.setVersionFailures(1);

  expect(ctx.broker.verifyVersion()).rejects.toMatchObject({
    code: 'unreachable',
    brokerCode: 'UNREACHABLE',
  });
});

test('it rejects a grant removal impd forbids as forbidden', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.port.createSecret('glm', 'custom', []);

  await ctx.broker.createHost('s1');
  await ctx.broker.createGrant('atc-s1', 'glm');

  ctx.port.setGrantRemovalFailure('FORBIDDEN');

  expect(ctx.broker.removeGrant('atc-s1', 'glm')).rejects.toMatchObject({ code: 'forbidden' });
});

test('it rejects the version check of an outdated impd as too old after one system info call', async () => {
  const impd = await startTestImpd({ version: '2.1.0' });

  onTestFinished(impd.stop);

  const port = createImpClientPort({ url: impd.url, readToken: () => TEST_TOKEN });

  const broker = buildImpCredentialBroker(port, {
    impPrefix: 'atc-',
    getImpName: (hostKey) => `atc-${hostKey}`,
    readImp: (hostName) => port.readImp(hostName),
    createImp: (hostKey) => port.createImp({ name: `atc-${hostKey}` }),
    destroyImp: (hostKey) => port.destroyImp(`atc-${hostKey}`),
  });

  const failure = await broker.verifyVersion().catch((error: unknown) => error);

  expect(failure).toMatchObject({ code: 'too_old', brokerCode: 'IMPD_OUTDATED' });
  expect(impd.calls.map((call) => call.procedure)).toStrictEqual(['system/info']);
});

test('it refuses grant scopes on an impd without the grantScopes feature as too old, naming the feature', async () => {
  const impd = await acquireSharedImpd({ features: { grantScopes: false } });

  const port = createImpClientPort({ url: impd.url, readToken: () => TEST_TOKEN });

  const broker = buildImpCredentialBroker(port, {
    impPrefix: 'atc-',
    getImpName: (hostKey) => `atc-${hostKey}`,
    readImp: (hostName) => port.readImp(hostName),
    createImp: (hostKey) => port.createImp({ name: `atc-${hostKey}`, image: 'ubuntu' }),
    destroyImp: (hostKey) => port.destroyImp(`atc-${hostKey}`),
  });

  expect(broker.verifyGrantScopes()).rejects.toMatchObject({
    code: 'too_old',
    brokerCode: 'IMPD_OUTDATED',
    message: expect.stringContaining('grantScopes'),
  });
});

test.each([
  ['one repo', ['widgets']],
  ['every repo', 'all'],
] as const)(
  'it leaves an imp holding a github-app grant scoped to %s',
  async (_label, repositories) => {
    const github = await startStubGitHub();
    const impd = await startTestImpd({ env: { IMP_BROKER_TEST_UPSTREAMS: github.upstreamsPath } });

    onTestFinished(impd.stop);

    await impd.seedImage('ubuntu');

    await impd.client.secrets.add({
      kind: 'github-app',
      name: 'gh-build',
      value: github.privateKey,
      githubApp: { clientId: 'Iv1.stub', installationId: '42' },
    });

    const port = createImpClientPort({ url: impd.url, readToken: () => TEST_TOKEN });

    const broker = buildImpCredentialBroker(port, {
      impPrefix: 'atc-',
      getImpName: (hostKey) => `atc-${hostKey}`,
      readImp: (hostName) => port.readImp(hostName),
      createImp: (hostKey) => port.createImp({ name: `atc-${hostKey}`, image: 'ubuntu' }),
      destroyImp: (hostKey) => port.destroyImp(`atc-${hostKey}`),
    });

    await broker.createHost('s1');

    await broker.createGrant('atc-s1', 'gh-build', {
      kind: 'github-app',
      owner: 'acme',
      repositories,
    });

    const grants = await broker.readGrantDetails('atc-s1');

    expect(grants).toStrictEqual([
      {
        secret: 'gh-build',
        scope: { kind: 'github-app', owner: 'acme', repositories },
        filter: null,
      },
    ]);
  },
);

test('it replaces the scope and the filter of a github-app grant an imp holds when it grants it again', async () => {
  const github = await startStubGitHub();
  const impd = await startTestImpd({ env: { IMP_BROKER_TEST_UPSTREAMS: github.upstreamsPath } });

  onTestFinished(impd.stop);

  await impd.seedImage('ubuntu');

  await impd.client.secrets.add({
    kind: 'github-app',
    name: 'gh-build',
    value: github.privateKey,
    githubApp: { clientId: 'Iv1.stub', installationId: '42' },
  });

  const port = createImpClientPort({ url: impd.url, readToken: () => TEST_TOKEN });

  const broker = buildImpCredentialBroker(port, {
    impPrefix: 'atc-',
    getImpName: (hostKey) => `atc-${hostKey}`,
    readImp: (hostName) => port.readImp(hostName),
    createImp: (hostKey) => port.createImp({ name: `atc-${hostKey}`, image: 'ubuntu' }),
    destroyImp: (hostKey) => port.destroyImp(`atc-${hostKey}`),
  });

  await broker.createHost('s1');

  await broker.createGrant(
    'atc-s1',
    'gh-build',
    { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
    { methods: ['GET'] },
  );

  await broker.createGrant('atc-s1', 'gh-build', {
    kind: 'github-app',
    owner: 'acme',
    repositories: 'all',
  });

  const grants = await broker.readGrantDetails('atc-s1');

  expect(grants).toStrictEqual([
    {
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: 'all' },
      filter: null,
    },
  ]);
});

test('it leaves no scoped grant on an imp it destroyed, so an imp made again under the name holds none', async () => {
  const github = await startStubGitHub();
  const impd = await startTestImpd({ env: { IMP_BROKER_TEST_UPSTREAMS: github.upstreamsPath } });

  onTestFinished(impd.stop);

  await impd.seedImage('ubuntu');

  await impd.client.secrets.add({
    kind: 'github-app',
    name: 'gh-build',
    value: github.privateKey,
    githubApp: { clientId: 'Iv1.stub', installationId: '42' },
  });

  const port = createImpClientPort({ url: impd.url, readToken: () => TEST_TOKEN });

  const broker = buildImpCredentialBroker(port, {
    impPrefix: 'atc-',
    getImpName: (hostKey) => `atc-${hostKey}`,
    readImp: (hostName) => port.readImp(hostName),
    createImp: (hostKey) => port.createImp({ name: `atc-${hostKey}`, image: 'ubuntu' }),
    destroyImp: (hostKey) => port.destroyImp(`atc-${hostKey}`),
  });

  await broker.createHost('s1');

  await broker.createGrant('atc-s1', 'gh-build', {
    kind: 'github-app',
    owner: 'acme',
    repositories: ['widgets'],
  });

  await broker.destroyHost('s1');
  await broker.createHost('s1');

  const grants = await broker.readGrantDetails('atc-s1');

  expect(grants).toStrictEqual([]);
});
