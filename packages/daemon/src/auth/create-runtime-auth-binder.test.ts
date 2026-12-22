import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { EffectRemainsError } from '@atc/plugin-api';
import type { AuthProfile, LaunchTicket } from '@atc/plugin-api';
import { buildMockAuthProfile } from '@atc/plugin-api/test-utils/build-mock-auth-profile';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toSessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockAuthBinding } from '../test-utils/build-mock-auth-binding';
import { buildStubBinderBroker } from '../test-utils/build-stub-binder-broker';
import { buildStubCredentialBroker } from '../test-utils/build-stub-credential-broker';
import { buildStubPregrantedBrokerHost } from '../test-utils/build-stub-pregranted-broker-host';
import { buildAuthBinding } from './build-auth-binding';
import { createRuntimeAuthBinder } from './create-runtime-auth-binder';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-auth-binder-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const host = buildStubBinderBroker('atc-');
  const binder = createRuntimeAuthBinder(store, ['old-broker-placeholder']);

  // A ready host s1 that holds gh-build, a github-app secret, scoped to these repos.
  const createScopedHost = async (repositories: 'all' | readonly string[]) => {
    host.setIdentity({
      name: 'atc-runtime',
      scope: 'manage',
      hosts: ['atc-*'],
      grantable: ['gh-build'],
    });

    host.createSecret('gh-build', 'github-app', []);

    const attemptID = await binder.createBinding(host, {
      hostKey: toSessionID('s1'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      binding: buildMockAuthBinding({
        profiles: ['github-build'],
        secrets: [
          {
            secret: 'gh-build',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories },
          },
        ],
        hash: 'h1',
      }),
    });

    await binder.updateReady(toSessionID('s1'), attemptID);

    host.calls.length = 0;
  };

  return {
    store,
    host,
    broker: buildStubCredentialBroker('atc-'),
    binder,
    createScopedHost,
  };
}

test('it provisions a host through the gate, a new remote VM and each grant, in that order, and records the remote VMand its grants', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  expect(ctx.host.calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
    'createHost atc-s1',
    'readGrants atc-s1',
    'createGrant atc-s1 glm',
  ]);

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));
  const grants = await ctx.store.readAuthGrants(toSessionID('s1'));
  const remoteHost = await ctx.host.readHost('atc-s1');

  invariant(remoteHost);

  expect(binding).toMatchObject({
    hostName: 'atc-s1',
    hostID: remoteHost.id,
    revision: 1,
    bindingHash: 'h1',
    state: 'provisioning',
    attemptID,
    hostCreatedByAttempt: true,
  });

  expect(grants).toMatchObject([
    {
      secret: 'glm',
      revision: 1,
      attemptID,
      preexisting: false,
      phase: 'granted',
    },
  ]);
});

test.each([['github-vm-agents'], ['gh']])(
  'it provisions a host whose github secret %s a VM host of version 5 lists as static with its github preset rules',
  async (secret) => {
    const ctx = await setupTest();

    ctx.host.setIdentity({
      name: 'atc-runtime',
      scope: 'manage',
      hosts: ['atc-*'],
      grantable: [secret],
    });

    ctx.host.createSecret(secret, 'static', [
      { host: 'github.com', header: 'authorization', scheme: 'basic', user: 'x-access-token' },
      { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
      { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
    ]);

    await ctx.binder.createBinding(ctx.host, {
      hostKey: toSessionID('s1'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      binding: buildMockAuthBinding({
        profiles: ['github'],
        secrets: [{ secret, kind: 'github', rules: [] }],
        hash: 'h1',
      }),
    });

    const grants = await ctx.store.readAuthGrants(toSessionID('s1'));

    expect(ctx.host.calls).toStrictEqual([
      'verifyVersion',
      'readIdentity',
      'readSecrets',
      'readHost atc-s1',
      'createHost atc-s1',
      'readGrants atc-s1',
      `createGrant atc-s1 ${secret}`,
    ]);

    expect(grants).toMatchObject([{ secret, revision: 1, phase: 'granted' }]);
  },
);

test('it provisions a host with two secrets in four round trips to the VM host', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.holdCalls();

  const created = ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  const gateRound = await ctx.host.waitForHeldCalls(4);

  ctx.host.releaseCalls();
  ctx.host.holdCalls();

  const createRound = await ctx.host.waitForHeldCalls(1);

  ctx.host.releaseCalls();
  ctx.host.holdCalls();

  const grantsReadRound = await ctx.host.waitForHeldCalls(1);

  ctx.host.releaseCalls();
  ctx.host.holdCalls();

  const grantRound = await ctx.host.waitForHeldCalls(2);

  ctx.host.releaseCalls();

  await created;

  expect([gateRound, createRound, grantsReadRound, grantRound]).toStrictEqual([
    ['verifyVersion', 'readIdentity', 'readSecrets', 'readHost atc-s1'],
    ['createHost atc-s1'],
    ['readGrants atc-s1'],
    ['createGrant atc-s1 glm', 'createGrant atc-s1 judge'],
  ]);
});

test('it refuses an outdated VM host as an unavailable host and records nothing', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.setOutdated(true);

  const created = ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await expect(created).rejects.toMatchObject({
    code: 'host_unavailable',
    data: { provider: 'remote-vm', problem: 'impd_outdated' },
  });

  const calls = [...ctx.host.calls];

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(calls).toStrictEqual(['verifyVersion', 'readIdentity', 'readSecrets', 'readHost atc-s1']);
  expect(binding).toBeNull();
});

test('it refuses a token that reaches every remote VMand records nothing', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'host-wide',
    scope: 'manage',
    hosts: null,
    grantable: ['glm'],
  });

  const created = ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await expect(created).rejects.toMatchObject({ code: 'auth_token_too_broad' });

  const calls = [...ctx.host.calls];

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(calls).toStrictEqual(['verifyVersion', 'readIdentity', 'readSecrets', 'readHost atc-s1']);
  expect(binding).toBeNull();
});

test('it refuses a secret whose rules differ from the binding and creates no remote VM', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
    { host: 'elsewhere.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const created = ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await expect(created).rejects.toMatchObject({ code: 'auth_secret_mismatch' });

  const calls = [...ctx.host.calls];

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(calls).toStrictEqual(['verifyVersion', 'readIdentity', 'readSecrets', 'readHost atc-s1']);
  expect(binding).toBeNull();
});

test('it refuses a remote VMthat already holds the name and grants nothing to it', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.host.createHost('s1');

  const created = ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await expect(created).rejects.toMatchObject({ code: 'auth_runtime_exists' });
  await expect(created).rejects.toHaveProperty('data', { hostName: 'atc-s1' });

  const calls = [...ctx.host.calls];

  const grants = await ctx.host.readGrants('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(calls).toStrictEqual([
    'createHost atc-s1',
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
  ]);

  expect(grants).toStrictEqual([]);
  expect(binding).toBeNull();
});

test('it takes back the remote VMa refused grant left and drops the record', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  // A rebind of the secret's rules leaves the token's grantable list behind.
  ctx.host.updateSecret('glm', [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }]);

  const created = ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await expect(created).rejects.toMatchObject({
    code: 'host_unavailable',
    data: { problem: 'forbidden' },
  });

  const imps = ctx.host.collectHostNames();

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(ctx.host.calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
    'createHost atc-s1',
    'readGrants atc-s1',
    'createGrant atc-s1 glm',
    'readIdentity',
    'readHost atc-s1',
    'destroyHost atc-s1',
    'readHost atc-s1',
  ]);

  expect(imps).toStrictEqual([]);
  expect(binding).toBeNull();
});

test('it verifies a bound host without granting anything again', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.calls.length = 0;

  const verified = await ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  expect(verified.state).toBe('ready');

  expect(ctx.host.calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
    'readGrants atc-s1',
  ]);
});

test('it verifies a bound host in one round trip to the VM host', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.holdCalls();

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  const round = await ctx.host.waitForHeldCalls(5);

  ctx.host.releaseCalls();

  await verified;

  expect(round).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
    'readGrants atc-s1',
  ]);
});

test('it refuses a host whose grant was revoked outside atc and grants it no more', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.host.removeGrant('atc-s1', 'glm');

  ctx.host.calls.length = 0;

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(verified).rejects.toMatchObject({
    code: 'auth_grant_missing',
    data: { missing: ['glm'] },
  });

  expect(ctx.host.calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
    'readGrants atc-s1',
  ]);
});

test('it refuses a host that holds a grant its binding does not', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.host.createGrant('atc-s1', 'judge');

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(verified).rejects.toMatchObject({
    code: 'auth_grants_mismatch',
    data: { extra: ['judge'] },
  });

  const grants = await ctx.host.readGrants('atc-s1');

  expect(grants).toStrictEqual(['glm', 'judge']);
});

test('it refuses a host whose used profiles changed before it reaches the VM host', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.calls.length = 0;

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'x-api-key', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
  );

  await expect(verified).rejects.toMatchObject({ code: 'auth_rebind_required' });

  expect(ctx.host.calls).toStrictEqual([]);
});

test('it refuses a remote VMmade again under the recorded name', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.host.destroyHost('s1');
  await ctx.host.createHost('s1');
  await ctx.host.createGrant('atc-s1', 'glm');

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(verified).rejects.toMatchObject({ code: 'auth_runtime_mismatch' });
});

test('it revokes every grant through the identity checks alone, without reading any secret', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'x-api-key', scheme: 'bearer' },
  ]);

  ctx.host.calls.length = 0;

  await ctx.binder.revokeBinding(ctx.host, toSessionID('s1'));

  const calls = [...ctx.host.calls];

  const grants = await ctx.host.readGrants('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));
  const rows = await ctx.store.readAuthGrants(toSessionID('s1'));

  expect(calls).toStrictEqual(['readIdentity', 'readHost atc-s1', 'removeGrant atc-s1 glm']);
  expect(grants).toStrictEqual([]);
  expect(binding).toMatchObject({ state: 'revoked', revokedAt: expect.toBeNumber() });
  expect(rows).toMatchObject([{ secret: 'glm', phase: 'revoked' }]);
});

test('it blocks every launch on a host once its grants are revoked', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.binder.revokeBinding(ctx.host, toSessionID('s1'));

  ctx.host.calls.length = 0;

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(verified).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { state: 'revoked' },
  });

  expect(ctx.host.calls).toStrictEqual([]);
});

test('it records the block of a revoke and keeps it pending when the VM host cannot be reached', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const revoked = ctx.binder.revokeBinding(null, toSessionID('s1'));

  await expect(revoked).rejects.toMatchObject({
    code: 'auth_revocation_pending',
    data: { pending: ['glm'] },
  });

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));
  const rows = await ctx.store.readAuthGrants(toSessionID('s1'));

  expect(binding).toMatchObject({ state: 'revocation_pending', revokedAt: null });
  expect(rows).toMatchObject([{ secret: 'glm', phase: 'revocation_pending' }]);
});

test('it counts a grant a secret rebind already dropped as revoked though the token can no longer revoke it', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.updateSecret('glm', [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }]);

  await ctx.binder.revokeBinding(ctx.host, toSessionID('s1'));

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(binding).toMatchObject({ state: 'revoked' });
});

test('it keeps a revoke pending when the token cannot revoke a grant the VM host still holds', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: [],
  });

  const revoked = ctx.binder.revokeBinding(ctx.host, toSessionID('s1'));

  await expect(revoked).rejects.toMatchObject({ code: 'auth_revocation_pending' });

  const grants = await ctx.host.readGrants('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(grants).toStrictEqual(['glm']);
  expect(binding).toMatchObject({ state: 'revocation_pending' });
});

test('it rebinds a host to the next revision, granting the new secret and revoking the dropped one', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.calls.length = 0;

  const revision = await ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['judge'],
      secrets: [
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
  );

  const calls = [...ctx.host.calls];

  const grants = await ctx.host.readGrants('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(revision).toBe(2);

  expect(calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readIdentity',
    'readHost atc-s1',
    'readGrants atc-s1',
    'createGrant atc-s1 judge',
    'removeGrant atc-s1 glm',
  ]);

  expect(grants).toStrictEqual(['judge']);

  expect(binding).toMatchObject({
    state: 'ready',
    revision: 2,
    bindingHash: 'h2',
    rebind: null,
  });
});

test('it removes only the grants a failed rebind added and keeps the remote VMat the old revision', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge', 'zeta'],
  });

  // Recreated after the token was made, so the token's list no longer
  // covers it and the VM host refuses its grant.
  ctx.host.createSecret('zeta', 'custom', [
    { host: 'zeta.example', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.removeSecret('zeta');

  ctx.host.createSecret('zeta', 'custom', [
    { host: 'zeta.example', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.calls.length = 0;

  const rebound = ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'judge', 'zeta'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'zeta',
          kind: 'custom',
          rules: [{ host: 'zeta.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
  );

  await expect(rebound).rejects.toMatchObject({ code: 'host_unavailable' });

  const calls = [...ctx.host.calls];

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  const imps = ctx.host.collectHostNames();

  const grants = await ctx.host.readGrants('atc-s1');

  expect(calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readIdentity',
    'readHost atc-s1',
    'readGrants atc-s1',
    'createGrant atc-s1 judge',
    'createGrant atc-s1 zeta',
    'removeGrant atc-s1 judge',
    'removeGrant atc-s1 zeta',
    'readGrants atc-s1',
  ]);

  expect(imps).toStrictEqual(['atc-s1']);
  expect(grants).toStrictEqual(['glm']);
  expect(binding).toMatchObject({ state: 'rebind_failed', revision: 1, bindingHash: 'h1' });
  expect(binding?.rebind).toMatchObject({ revision: 2, bindingHash: 'h2' });
});

test('it takes back one attempt without touching the remote VMor grants of another host', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const first = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s2'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  ctx.host.calls.length = 0;

  await ctx.binder.removeAttempt(ctx.host, toSessionID('s1'), first);

  const calls = [...ctx.host.calls];
  const imps = ctx.host.collectHostNames();

  const grants = await ctx.host.readGrants('atc-s2');
  const firstBinding = await ctx.store.readAuthBinding(toSessionID('s1'));
  const secondBinding = await ctx.store.readAuthBinding(toSessionID('s2'));

  expect(calls).toStrictEqual([
    'readIdentity',
    'readHost atc-s1',
    'destroyHost atc-s1',
    'readHost atc-s1',
  ]);

  expect(imps).toStrictEqual(['atc-s2']);
  expect(grants).toStrictEqual(['glm']);
  expect(firstBinding).toBeNull();
  expect(secondBinding).toMatchObject({ hostKey: 's2', state: 'provisioning' });
});

test('it leaves a host alone when asked to take back an attempt other than the one it holds', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  ctx.host.calls.length = 0;

  await ctx.binder.removeAttempt(ctx.host, toSessionID('s1'), 'another-attempt');

  expect(ctx.host.calls).toStrictEqual([]);
  expect(ctx.host.collectHostNames()).toStrictEqual(['atc-s1']);
});

test('it forgets a bound host by destroying its remote VMand dropping the record', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.calls.length = 0;

  const forgotten = await ctx.binder.forgetBinding(ctx.host, toSessionID('s1'));

  const calls = [...ctx.host.calls];

  const secrets = await ctx.host.readSecrets();

  const imps = ctx.host.collectHostNames();
  const secretNames = secrets.map((secret) => secret.name);

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(forgotten).toBeTrue();

  expect(calls).toStrictEqual([
    'readIdentity',
    'readHost atc-s1',
    'destroyHost atc-s1',
    'readHost atc-s1',
  ]);

  expect(imps).toStrictEqual([]);
  expect(secretNames).toStrictEqual(['glm', 'judge']);
  expect(binding).toBeNull();
});

test('it refuses to forget a host whose remote VMwas made again and leaves that remote VMalone', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.host.destroyHost('s1');
  await ctx.host.createHost('s1');

  const forgotten = ctx.binder.forgetBinding(ctx.host, toSessionID('s1'));

  await expect(forgotten).rejects.toMatchObject({ code: 'auth_revocation_pending' });

  const imps = ctx.host.collectHostNames();

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(imps).toStrictEqual(['atc-s1']);
  expect(binding).toMatchObject({ state: 'revocation_pending' });
});

test('it takes back a provisioning attempt no fleet entry lists as a daemon starts, and leaves a listed host alone', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  for (const hostKey of ['s1', 's2']) {
    await ctx.binder.createBinding(ctx.host, {
      hostKey: toSessionID(hostKey),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      binding: buildMockAuthBinding({
        profiles: ['glm'],
        secrets: [
          {
            secret: 'glm',
            kind: 'custom',
            rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
          },
        ],
        hash: 'h1',
      }),
    });
  }

  const logged: string[] = [];

  await ctx.binder.reconcileBindings(
    (target) => (target === 'box' ? ctx.host : null),
    new Set([toSessionID('s2')]),
    (line) => {
      logged.push(line);
    },
  );

  const imps = ctx.host.collectHostNames();

  const firstBinding = await ctx.store.readAuthBinding(toSessionID('s1'));
  const secondBinding = await ctx.store.readAuthBinding(toSessionID('s2'));

  expect(logged).toStrictEqual([]);
  expect(imps).toStrictEqual(['atc-s2']);
  expect(firstBinding).toBeNull();
  expect(secondBinding).toMatchObject({ state: 'provisioning' });
});

test('it fails a rebind a stopped daemon left in flight and revokes only the grants it added', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  await ctx.store.updateAuthBinding(
    toSessionID('s1'),
    {
      state: 'provisioning',
      rebind: { revision: 2, bindingHash: 'h2', bindingJSON: '{}', attemptID: 'rebind-1' },
    },
    2000,
  );

  await ctx.store.upsertAuthGrant(
    {
      hostKey: toSessionID('s1'),
      secret: 'judge',
      revision: 2,
      attemptID: 'rebind-1',
      preexisting: false,
      phase: 'granted',
    },
    2000,
  );

  await ctx.host.createGrant('atc-s1', 'judge');

  await ctx.binder.reconcileBindings(
    () => ctx.host,
    new Set([toSessionID('s1')]),
    () => {},
  );

  const grants = await ctx.host.readGrants('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(grants).toStrictEqual(['glm']);
  expect(binding).toMatchObject({ state: 'rebind_failed', revision: 1 });
});

test('it rebinds a provisioned host whose spawn listed but never recorded its start', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  const revision = await ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(revision).toBe(2);
  expect(binding).toMatchObject({ state: 'ready', revision: 2, rebind: null });
});

test('it refuses to rebind a host whose spawn is still provisioning before it created the remote VM', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.store.createAuthBinding(
    {
      hostKey: toSessionID('s1'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      hostName: 'atc-s1',
      bindingHash: 'h1',
      bindingJSON: '{"secrets":[]}',
      attemptID: 'attempt-1',
    },
    1000,
  );

  const rebound = ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(rebound).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { state: 'provisioning' },
  });
});

test('it refuses to take back an attempt through a target whose remote VMprefix changed, and destroys no remote VM', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  const renamed = ctx.host.buildRenamedBroker('atc-new-');

  await renamed.createHost('s1');

  const removed = ctx.binder.removeAttempt(renamed, toSessionID('s1'), attemptID);

  await expect(removed).rejects.toThrowWithMessage(
    EffectRemainsError,
    /^atc could not take back the runtime auth of host s1 \(/u,
  );

  const imps = ctx.host.collectHostNames().toSorted();

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(imps).toStrictEqual(['atc-new-s1', 'atc-s1']);
  expect(binding).toMatchObject({ state: 'rollback_pending' });
});

test('it keeps the grants a failed rebind added while the VM host cannot be reached', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  await ctx.store.updateAuthBinding(
    toSessionID('s1'),
    {
      state: 'provisioning',
      rebind: { revision: 2, bindingHash: 'h2', bindingJSON: '{}', attemptID: 'rebind-1' },
    },
    2000,
  );

  await ctx.store.upsertAuthGrant(
    {
      hostKey: toSessionID('s1'),
      secret: 'judge',
      revision: 2,
      attemptID: 'rebind-1',
      preexisting: false,
      phase: 'granted',
    },
    2000,
  );

  await ctx.host.createGrant('atc-s1', 'judge');

  await ctx.binder.reconcileBindings(
    () => null,
    new Set([toSessionID('s1')]),
    () => {},
  );

  const grants = await ctx.host.readGrants('atc-s1');

  expect(grants).toStrictEqual(['glm', 'judge']);
});

test('it retries the removal of the grants a failed rebind added on a later start once the VM host is reachable', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  await ctx.store.updateAuthBinding(
    toSessionID('s1'),
    {
      state: 'provisioning',
      rebind: { revision: 2, bindingHash: 'h2', bindingJSON: '{}', attemptID: 'rebind-1' },
    },
    2000,
  );

  await ctx.store.upsertAuthGrant(
    {
      hostKey: toSessionID('s1'),
      secret: 'judge',
      revision: 2,
      attemptID: 'rebind-1',
      preexisting: false,
      phase: 'granted',
    },
    2000,
  );

  await ctx.host.createGrant('atc-s1', 'judge');

  await ctx.binder.reconcileBindings(
    () => null,
    new Set([toSessionID('s1')]),
    () => {},
  );

  const grantsWhileUnreachable = await ctx.host.readGrants('atc-s1');

  await ctx.binder.reconcileBindings(
    () => ctx.host,
    new Set([toSessionID('s1')]),
    () => {},
  );

  const grants = await ctx.host.readGrants('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(grantsWhileUnreachable).toStrictEqual(['glm', 'judge']);
  expect(grants).toStrictEqual(['glm']);
  expect(binding).toMatchObject({ state: 'rebind_failed', revision: 1 });
});

test('it hands a launch over before a revoke that arrives during its admission, which then completes', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const order: string[] = [];
  const revoked: Promise<void>[] = [];

  await ctx.binder.withLaunchAdmission(
    toSessionID('s1'),
    { revision: 1, hash: 'h1', attemptID: null },
    'start',
    () => {
      revoked.push(
        (async () => {
          await ctx.binder.revokeBinding(ctx.host, toSessionID('s1'));

          order.push('revoked');
        })(),
      );

      order.push('sent');
    },
  );

  await Promise.all(revoked);

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(order).toStrictEqual(['sent', 'revoked']);
  expect(binding).toMatchObject({ state: 'revoked' });
});

test('it refuses a launch whose admission waits behind a revoke, handing nothing over', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const sent: string[] = [];
  const revoked = ctx.binder.revokeBinding(ctx.host, toSessionID('s1'));

  const admitted = ctx.binder.withLaunchAdmission(
    toSessionID('s1'),
    { revision: 1, hash: 'h1', attemptID: null },
    'start',
    () => {
      sent.push('start');
    },
  );

  await Promise.allSettled([admitted, revoked]);

  await expect(admitted).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { state: 'revoked' },
  });

  expect(sent).toStrictEqual([]);
});

test('it refuses a start planned under another binding hash than the ready one', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const sent: string[] = [];

  const admitted = ctx.binder.withLaunchAdmission(
    toSessionID('s1'),
    { revision: 1, hash: 'h0', attemptID: null },
    'start',
    () => {
      sent.push('start');
    },
  );

  await expect(admitted).rejects.toMatchObject({ code: 'auth_rebind_required' });

  expect(sent).toStrictEqual([]);
});

test('it holds a launch admission until its ticket is checked and lets the request go at the check', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const tickets: LaunchTicket[] = [];

  await ctx.binder.withLaunchAdmission(
    toSessionID('s1'),
    { revision: 1, hash: 'h1', attemptID: null },
    'start',
    (ticket) => {
      tickets.push(ticket);
    },
  );

  const [ticket] = tickets;

  invariant(ticket);

  const held = ctx.binder.countPendingAdmissions(toSessionID('s1'));
  const refusal = ticket.check();

  expect(held).toBe(1);
  expect(refusal).toBeNull();
  expect(ctx.binder.countPendingAdmissions(toSessionID('s1'))).toBe(0);
});

test('it returns the launch admission of each ticket released unchecked', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const tickets: LaunchTicket[] = [];

  await Promise.all(
    (['start', 'attach', 'attach'] as const).map((kind) =>
      ctx.binder.withLaunchAdmission(
        toSessionID('s1'),
        { revision: 1, hash: 'h1', attemptID: null },
        kind,
        (ticket) => {
          tickets.push(ticket);
        },
      ),
    ),
  );

  const held = ctx.binder.countPendingAdmissions(toSessionID('s1'));

  for (const ticket of tickets) {
    ticket.release();
  }

  expect(held).toBe(3);
  expect(ctx.binder.countPendingAdmissions(toSessionID('s1'))).toBe(0);
});

test('it refuses to verify a host with no binding as blocked', async () => {
  const ctx = await setupTest();

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(verified).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { host: 's1', state: null },
  });
});

test('it refuses a launch on a host with no binding as blocked, handing nothing over', async () => {
  const ctx = await setupTest();

  const send = mock<(ticket: LaunchTicket) => void>();

  const admitted = ctx.binder.withLaunchAdmission(
    toSessionID('s1'),
    { revision: 1, hash: 'h1', attemptID: null },
    'start',
    send,
  );

  await expect(admitted).rejects.toMatchObject({
    code: 'auth_blocked',
    data: { host: 's1', state: null },
  });

  expect(send).not.toHaveBeenCalled();
});

test('it refuses to rebind a host with no binding', async () => {
  const ctx = await setupTest();

  const rebound = ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(rebound).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { host: 's1', problem: 'no_auth_binding' },
  });
});

test('it refuses to rebind a host revoked before its spawn recorded the remote VM', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.store.createAuthBinding(
    {
      hostKey: toSessionID('s1'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      hostName: 'atc-s1',
      bindingHash: 'h1',
      bindingJSON: '{"secrets":[]}',
      attemptID: 'attempt-1',
    },
    1000,
  );

  await ctx.binder.revokeBinding(ctx.host, toSessionID('s1'));

  const rebound = ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(rebound).rejects.toMatchObject({
    code: 'auth_runtime_mismatch',
    data: { host: 's1', hostName: 'atc-s1', recordedID: null, actualID: null },
  });
});

test('it refuses a new remote VM that already holds a grant, grants it nothing and takes it back', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const created = ctx.binder.createBinding(buildStubPregrantedBrokerHost(ctx.host, 'judge'), {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await expect(created).rejects.toMatchObject({
    code: 'auth_grants_mismatch',
    data: { host: 's1', extra: ['judge'] },
  });

  const calls = [...ctx.host.calls];

  expect(calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
    'createHost atc-s1',
    'createGrant atc-s1 judge',
    'readGrants atc-s1',
    'readIdentity',
    'readHost atc-s1',
    'destroyHost atc-s1',
    'readHost atc-s1',
  ]);
});

test('it fails a rebind that cannot revoke a secret the new binding drops as revocation pending', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.setGrantRemovalFailure('INTERNAL');

  const rebound = ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['judge'],
      secrets: [
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
  );

  await expect(rebound).rejects.toMatchObject({
    code: 'auth_revocation_pending',
    data: { host: 's1', pending: ['glm'] },
  });

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(binding).toMatchObject({ state: 'rebind_failed', revision: 1, bindingHash: 'h1' });
});

test('it revokes a host whose grants an earlier revoke already removed, as revoked again', async () => {
  const ctx = await setupTest();

  ctx.broker.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.broker.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.broker, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'broker:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.binder.revokeBinding(ctx.broker, toSessionID('s1'));

  ctx.broker.calls.length = 0;

  await ctx.binder.revokeBinding(ctx.broker, toSessionID('s1'));

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));
  const rows = await ctx.store.readAuthGrants(toSessionID('s1'));

  expect(ctx.broker.calls).toStrictEqual([
    'readIdentity',
    'readHost atc-s1',
    'removeGrant atc-s1 glm',
  ]);

  expect(binding).toMatchObject({ state: 'revoked' });
  expect(rows).toMatchObject([{ secret: 'glm', phase: 'revoked' }]);
});

test('it forgets a bound host by destroying it through the broker and dropping the record', async () => {
  const ctx = await setupTest();

  ctx.broker.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.broker.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.broker, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'broker:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.broker.calls.length = 0;

  const forgotten = await ctx.binder.forgetBinding(ctx.broker, toSessionID('s1'));

  const calls = [...ctx.broker.calls];

  const host = await ctx.broker.readHost('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(forgotten).toBeTrue();

  expect(calls).toStrictEqual([
    'readIdentity',
    'readHost atc-s1',
    'destroyHost atc-s1',
    'readHost atc-s1',
  ]);

  expect(host).toBeNull();
  expect(binding).toBeNull();
});

test('it forgets a bound host that the broker no longer holds as done, destroying nothing', async () => {
  const ctx = await setupTest();

  ctx.broker.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.broker.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.broker, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'broker:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.broker.destroyHost('s1');

  ctx.broker.calls.length = 0;

  const forgotten = await ctx.binder.forgetBinding(ctx.broker, toSessionID('s1'));
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(forgotten).toBeTrue();
  expect(ctx.broker.calls).toStrictEqual(['readIdentity', 'readHost atc-s1', 'readHost atc-s1']);
  expect(binding).toBeNull();
});

test('it refuses to forget a host the broker made again under the recorded name and leaves it alone', async () => {
  const ctx = await setupTest();

  ctx.broker.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm'],
  });

  ctx.broker.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.broker, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'broker:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.broker.destroyHost('s1');

  const remade = await ctx.broker.createHost('s1');

  const forgotten = ctx.binder.forgetBinding(ctx.broker, toSessionID('s1'));

  await expect(forgotten).rejects.toMatchObject({ code: 'auth_revocation_pending' });

  const host = await ctx.broker.readHost('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(host).toStrictEqual(remade);
  expect(binding).toMatchObject({ state: 'revocation_pending' });
});

test('it rebinds a changed selection at a verify given a rebind, granting the added secret at the next revision', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const verified = await ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  const grants = await ctx.host.readGrants('atc-s1');

  expect(verified).toMatchObject({ state: 'ready', revision: 2, bindingHash: 'h2', rebind: null });
  expect(grants).toIncludeSameMembers(['glm', 'judge']);
});

test('it logs one line for each rebind at a verify with the host, the revisions, and the profiles it adds and drops', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const log = mock<(line: string) => void>();

  await ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['judge'],
      secrets: [
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log },
  );

  expect(log).toHaveBeenCalledExactlyOnceWith(
    'atc: rebound the runtime auth of host s1 from revision 1 to revision 2 (added profiles: judge; removed profiles: glm)',
  );
});

test('it revokes the grant of a dropped profile at a verify given a rebind', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const verified = await ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  const grants = await ctx.host.readGrants('atc-s1');

  expect(verified).toMatchObject({ state: 'ready', revision: 2, bindingHash: 'h2' });
  expect(grants).toStrictEqual(['glm']);
});

test('it refuses a changed selection at a verify given a rebind when the remote VMlost a grant both bindings keep, granting nothing', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.host.removeGrant('atc-s1', 'glm');

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  await expect(verified).rejects.toMatchObject({ code: 'auth_grant_missing' });

  const grants = await ctx.host.readGrants('atc-s1');
  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(grants).toStrictEqual([]);
  expect(binding).toMatchObject({ state: 'ready', revision: 1, bindingHash: 'h1' });
});

test('it refuses a changed selection at a verify given a rebind when the remote VMwas made again under the recorded name', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);
  await ctx.host.destroyHost('s1');
  await ctx.host.createHost('s1');
  await ctx.host.createGrant('atc-s1', 'glm');

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  await expect(verified).rejects.toMatchObject({ code: 'auth_runtime_mismatch' });

  const grants = await ctx.host.readGrants('atc-s1');

  expect(grants).toStrictEqual(['glm']);
});

test('it leaves a rebind that fails at a verify blocked as a failed rebind at the old revision', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.setGrantRemovalFailure('INTERNAL');

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  await expect(verified).rejects.toMatchObject({ code: 'auth_revocation_pending' });

  const binding = await ctx.store.readAuthBinding(toSessionID('s1'));

  expect(binding).toMatchObject({ state: 'rebind_failed', revision: 1, bindingHash: 'h1' });
});

test('it retries a failed rebind at the next verify given a rebind and moves the binding to the next revision', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.setGrantRemovalFailure('INTERNAL');

  const failed = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  await expect(failed).toReject();

  ctx.host.setGrantRemovalFailure(null);

  const verified = await ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  const grants = await ctx.host.readGrants('atc-s1');

  expect(verified).toMatchObject({ state: 'ready', revision: 2, bindingHash: 'h2', rebind: null });
  expect(grants).toStrictEqual(['glm']);
});

test('it retries a failed rebind at the next verify given a rebind after taking back a grant whose removal failed', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge', 'zeta'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('zeta', 'custom', [
    { host: 'zeta.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.setGrantRemovalFailure('INTERNAL');

  const failed = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'zeta'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'zeta',
          kind: 'custom',
          rules: [{ host: 'zeta.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  await expect(failed).toReject();

  const left = await ctx.host.readGrants('atc-s1');

  ctx.host.setGrantRemovalFailure(null);

  const verified = await ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'zeta'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'zeta',
          kind: 'custom',
          rules: [{ host: 'zeta.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  const grants = await ctx.host.readGrants('atc-s1');

  expect(left).toIncludeSameMembers(['glm', 'judge', 'zeta']);
  expect(verified).toMatchObject({ state: 'ready', revision: 2, bindingHash: 'h2' });
  expect(grants).toIncludeSameMembers(['glm', 'zeta']);
});

test('it keeps the pending admission of another harness on the host through a rebind at a verify', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('judge', 'custom', [
    { host: 'judge.example', header: 'authorization', scheme: 'bearer' },
  ]);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  const tickets: LaunchTicket[] = [];

  await ctx.binder.withLaunchAdmission(
    toSessionID('s1'),
    { revision: 1, hash: 'h1', attemptID: null },
    'attach',
    (ticket) => {
      tickets.push(ticket);
    },
  );

  await ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        {
          secret: 'glm',
          kind: 'custom',
          rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
        },
        {
          secret: 'judge',
          kind: 'custom',
          rules: [{ host: 'judge.example', header: 'authorization', scheme: 'bearer' }],
        },
      ],
      hash: 'h2',
    }),
    { log: mock<(line: string) => void>() },
  );

  const [ticket] = tickets;

  invariant(ticket);

  expect(ticket.check()).toBeNull();
});

test('it verifies a host bound under an older form of the same grants and moves the binding to the current form at its revision', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh'],
  });

  ctx.host.createSecret('gh', 'github', [
    { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
  ]);

  const planned = buildAuthBinding(
    {
      id: 'glm',
      baseURL: 'https://api.z.ai/api/anthropic',
      auth: { profiles: ['gh'], placeholderEnv: {} },
    },
    new Map([
      [
        'gh',
        buildMockAuthProfile({
          name: 'gh',
          secret: 'gh',
          kind: 'github',
          env: { GH_TOKEN: 'broker-placeholder' },
        }),
      ],
    ]),
    [],
    null,
  );

  invariant('binding' in planned);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: planned.binding,
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  await ctx.store.updateAuthBinding(
    toSessionID('s1'),
    {
      bindingHash: '5f'.repeat(32),
      bindingJSON: JSON.stringify({
        agent: 'glm',
        baseURL: 'https://api.z.ai/api/anthropic',
        profiles: ['gh'],
        secrets: [
          {
            secret: 'gh',
            kind: 'github',
            rules: [
              { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
              {
                host: 'github.com',
                header: 'authorization',
                scheme: 'basic',
                user: 'x-access-token',
              },
              { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
            ],
          },
        ],
        placeholderEnv: {},
        profileEnv: { GH_TOKEN: 'old-broker-placeholder' },
        hash: '5f'.repeat(32),
      }),
    },
    1000,
  );

  ctx.host.calls.length = 0;

  const verified = await ctx.binder.verifyBinding(ctx.host, toSessionID('s1'), planned.binding);

  expect(verified).toMatchObject({
    state: 'ready',
    revision: 1,
    bindingHash: planned.binding.hash,
    bindingJSON: JSON.stringify(planned.binding),
  });

  expect(ctx.host.calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'readSecrets',
    'readHost atc-s1',
    'readGrants atc-s1',
  ]);
});

test('it admits a start planned under the current form once a host bound under an older form of the same grants verifies', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh'],
  });

  ctx.host.createSecret('gh', 'github', [
    { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
  ]);

  const planned = buildAuthBinding(
    {
      id: 'glm',
      baseURL: 'https://api.z.ai/api/anthropic',
      auth: { profiles: ['gh'], placeholderEnv: {} },
    },
    new Map([
      [
        'gh',
        buildMockAuthProfile({
          name: 'gh',
          secret: 'gh',
          kind: 'github',
          env: { GH_TOKEN: 'broker-placeholder' },
        }),
      ],
    ]),
    [],
    null,
  );

  invariant('binding' in planned);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: planned.binding,
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  await ctx.store.updateAuthBinding(
    toSessionID('s1'),
    {
      bindingHash: '5f'.repeat(32),
      bindingJSON: JSON.stringify({
        agent: 'glm',
        baseURL: 'https://api.z.ai/api/anthropic',
        profiles: ['gh'],
        secrets: [
          {
            secret: 'gh',
            kind: 'github',
            rules: [
              { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
              {
                host: 'github.com',
                header: 'authorization',
                scheme: 'basic',
                user: 'x-access-token',
              },
              { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
            ],
          },
        ],
        placeholderEnv: {},
        profileEnv: { GH_TOKEN: 'old-broker-placeholder' },
        hash: '5f'.repeat(32),
      }),
    },
    1000,
  );

  await ctx.binder.verifyBinding(ctx.host, toSessionID('s1'), planned.binding);

  const sent: string[] = [];

  await ctx.binder.withLaunchAdmission(
    toSessionID('s1'),
    { revision: 1, hash: planned.binding.hash, attemptID: null },
    'start',
    () => {
      sent.push('start');
    },
  );

  expect(sent).toStrictEqual(['start']);
});

test('it refuses a host bound under an older form whose grants changed since, with the rebind message, before it reaches the VM host', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh', 'glm'],
  });

  ctx.host.createSecret('gh', 'github', [
    { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.host.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  const githubProfile = buildMockAuthProfile({
    name: 'gh',
    secret: 'gh',
    kind: 'github',
    env: { GH_TOKEN: 'broker-placeholder' },
  });

  const bound = buildAuthBinding(
    {
      id: 'glm',
      baseURL: 'https://api.z.ai/api/anthropic',
      auth: { profiles: ['gh'], placeholderEnv: {} },
    },
    new Map([['gh', githubProfile]]),
    [],
    null,
  );

  const changed = buildAuthBinding(
    {
      id: 'glm',
      baseURL: 'https://api.z.ai/api/anthropic',
      auth: { profiles: ['gh', 'glm'], placeholderEnv: {} },
    },
    new Map<string, AuthProfile>([
      ['gh', githubProfile],
      [
        'glm',
        buildMockAuthProfile({
          name: 'glm',
          secret: 'glm',
          host: 'api.z.ai',
          header: 'authorization',
        }),
      ],
    ]),
    [],
    null,
  );

  invariant('binding' in bound && 'binding' in changed);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: bound.binding,
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  await ctx.store.updateAuthBinding(
    toSessionID('s1'),
    {
      bindingHash: '5f'.repeat(32),
      bindingJSON: JSON.stringify({
        agent: 'glm',
        baseURL: 'https://api.z.ai/api/anthropic',
        profiles: ['gh'],
        secrets: [
          {
            secret: 'gh',
            kind: 'github',
            rules: [
              { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
              {
                host: 'github.com',
                header: 'authorization',
                scheme: 'basic',
                user: 'x-access-token',
              },
              { host: 'uploads.github.com', header: 'authorization', scheme: 'bearer' },
            ],
          },
        ],
        placeholderEnv: {},
        profileEnv: { GH_TOKEN: 'old-broker-placeholder' },
        hash: '5f'.repeat(32),
      }),
    },
    1000,
  );

  ctx.host.calls.length = 0;

  const verified = ctx.binder.verifyBinding(ctx.host, toSessionID('s1'), changed.binding);

  await expect(verified).rejects.toThrowWithMessage(
    AtcError,
    'the auth profiles host s1 uses changed since it was bound; rebind it to adopt them',
  );

  expect(ctx.host.calls).toStrictEqual([]);
});

test("it grants a github-app secret scoped to the binding's repo when it provisions a host", async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh-build'],
  });

  ctx.host.createSecret('gh-build', 'github-app', [
    { host: 'api.github.com', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        },
      ],
      hash: 'h1',
    }),
  });

  const calls = [...ctx.host.calls];

  const grants = await ctx.host.readGrantDetails('atc-s1');

  expect(calls).toStrictEqual([
    'verifyVersion',
    'readIdentity',
    'verifyGrantScopes',
    'readSecrets',
    'readHost atc-s1',
    'createHost atc-s1',
    'readGrants atc-s1',
    'createGrant atc-s1 gh-build acme ["widgets"]',
  ]);

  expect(grants).toStrictEqual([
    {
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      filter: null,
    },
  ]);
});

test('it refuses to provision a host for a github-app secret on a broker without grant scopes, creating nothing', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh-read'],
  });

  ctx.host.createSecret('gh-read', 'github-app', []);
  ctx.host.setGrantScopes(false);

  const failure = await ctx.binder
    .createBinding(ctx.host, {
      hostKey: toSessionID('s1'),
      target: 'box',
      targetIdentity: 'remote-vm:test',
      binding: buildMockAuthBinding({
        profiles: ['github-read'],
        secrets: [
          {
            secret: 'gh-read',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories: 'all' },
          },
        ],
        hash: 'h1',
      }),
    })
    .catch((error: unknown) => error);

  expect(failure).toMatchObject({
    code: 'host_unavailable',
    message: expect.stringContaining('lacks the grantScopes feature'),
  });

  expect(ctx.host.collectHostNames()).toStrictEqual([]);
});

test('it grants nothing again on a rebind whose scope the host already holds', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  await ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        },
      ],
      hash: 'h2',
    }),
  );

  expect(ctx.host.calls.filter((call) => call.startsWith('createGrant'))).toStrictEqual([]);
});

test('it grants a github-app secret again on a rebind that changes its scope', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  await ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: 'all' },
        },
      ],
      hash: 'h2',
    }),
  );

  const calls = ctx.host.calls.filter((call) => call.startsWith('createGrant'));

  const grants = await ctx.host.readGrantDetails('atc-s1');

  expect(calls).toStrictEqual(['createGrant atc-s1 gh-build acme "all"']);

  expect(grants).toStrictEqual([
    {
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: 'all' },
      filter: null,
    },
  ]);
});

test('it grants a github-app secret again on a rebind that changes only its owner', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  await ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'gizmo-co', repositories: ['widgets'] },
        },
      ],
      hash: 'h2',
    }),
  );

  const calls = ctx.host.calls.filter((call) => call.startsWith('createGrant'));

  const grants = await ctx.host.readGrantDetails('atc-s1');

  expect(calls).toStrictEqual(['createGrant atc-s1 gh-build gizmo-co ["widgets"]']);

  expect(grants).toStrictEqual([
    {
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'gizmo-co', repositories: ['widgets'] },
      filter: null,
    },
  ]);
});

test('it grants a github-app secret again on a rebind when the held grant carries a filter', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  ctx.host.updateGrantFilter('atc-s1', 'gh-build');

  await ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        },
      ],
      hash: 'h2',
    }),
  );

  const grants = await ctx.host.readGrantDetails('atc-s1');

  expect(grants).toStrictEqual([
    {
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      filter: null,
    },
  ]);
});

test.each([['repo'], ['owner']] as const)(
  "it refuses to provision a host for a github-app profile taking the host repo's %s on a broker without grant scopes, even when the workspace gave it no repo",
  async (takesHostRepo) => {
    const ctx = await setupTest();

    ctx.host.setGrantScopes(false);

    const failure = await ctx.binder
      .createBinding(ctx.host, {
        hostKey: toSessionID('s1'),
        target: 'box',
        targetIdentity: 'remote-vm:test',
        binding: buildMockAuthBinding({
          profiles: ['github-build'],
          secrets: [],
          takesHostRepo,
          hash: 'h1',
        }),
      })
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: 'host_unavailable',
      message: expect.stringContaining('lacks the grantScopes feature'),
    });

    expect(ctx.host.collectHostNames()).toStrictEqual([]);
  },
);

test('it rebinds a host bound to no github-app secret on a broker without grant scopes', async () => {
  const ctx = await setupTest();

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['glm', 'judge'],
  });

  ctx.host.createSecret('glm', 'custom', []);
  ctx.host.createSecret('judge', 'custom', []);

  const attemptID = await ctx.binder.createBinding(ctx.host, {
    hostKey: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote-vm:test',
    binding: buildMockAuthBinding({
      profiles: ['glm'],
      secrets: [{ secret: 'glm', kind: 'custom', rules: [] }],
      hash: 'h1',
    }),
  });

  await ctx.binder.updateReady(toSessionID('s1'), attemptID);

  ctx.host.setGrantScopes(false);

  const revision = await ctx.binder.updateBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['glm', 'judge'],
      secrets: [
        { secret: 'glm', kind: 'custom', rules: [] },
        { secret: 'judge', kind: 'custom', rules: [] },
      ],
      hash: 'h2',
    }),
  );

  const grants = await ctx.host.readGrants('atc-s1');

  expect(revision).toBe(2);
  expect(grants).toStrictEqual(['glm', 'judge']);
});

test('it refuses a launch on a host that holds a github-app grant under another scope than its binding', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  await ctx.host.createGrant('atc-s1', 'gh-build', {
    kind: 'github-app',
    owner: 'acme',
    repositories: 'all',
  });

  const verified = ctx.binder.verifyBinding(
    ctx.host,
    toSessionID('s1'),
    buildMockAuthBinding({
      profiles: ['github-build'],
      secrets: [
        {
          secret: 'gh-build',
          kind: 'github-app',
          rules: [],
          scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
        },
      ],
      hash: 'h1',
    }),
  );

  await expect(verified).rejects.toMatchObject({
    code: 'auth_grants_mismatch',
    data: { host: 's1', rescoped: ['gh-build'] },
  });
});

test('it puts back the scope of a github-app grant a failed rebind widened', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh-build', 'zeta'],
  });

  // Recreated after the token was made, so the token's list no longer covers it and the VM host
  // refuses its grant.
  ctx.host.createSecret('zeta', 'custom', []);
  ctx.host.removeSecret('zeta');
  ctx.host.createSecret('zeta', 'custom', []);

  await ctx.binder
    .updateBinding(
      ctx.host,
      toSessionID('s1'),
      buildMockAuthBinding({
        profiles: ['github-build', 'zeta'],
        secrets: [
          {
            secret: 'gh-build',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories: 'all' },
          },
          { secret: 'zeta', kind: 'custom', rules: [] },
        ],
        hash: 'h2',
      }),
    )
    .catch(() => null);

  const grants = await ctx.host.readGrantDetails('atc-s1');

  expect(grants).toStrictEqual([
    {
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      filter: null,
    },
  ]);
});

test('it takes off a github-app grant a failed rebind replaced when the broker refuses the scope the host held', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  ctx.host.clearGrantScope('atc-s1', 'gh-build');

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh-build', 'zeta'],
  });

  // Recreated after the token was made, so the token's list no longer covers it and the VM host
  // refuses its grant.
  ctx.host.createSecret('zeta', 'custom', []);
  ctx.host.removeSecret('zeta');
  ctx.host.createSecret('zeta', 'custom', []);

  await ctx.binder
    .updateBinding(
      ctx.host,
      toSessionID('s1'),
      buildMockAuthBinding({
        profiles: ['github-build', 'zeta'],
        secrets: [
          {
            secret: 'gh-build',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
          },
          { secret: 'zeta', kind: 'custom', rules: [] },
        ],
        hash: 'h2',
      }),
    )
    .catch(() => null);

  const grants = await ctx.host.readGrantDetails('atc-s1');

  expect(grants).toStrictEqual([]);
});

test('it refuses a launch on a github-app host whose broker lost grant scopes, reading no grant details', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost(['widgets']);

  ctx.host.setGrantScopes(false);

  const failure = await ctx.binder
    .verifyBinding(
      ctx.host,
      toSessionID('s1'),
      buildMockAuthBinding({
        profiles: ['github-build'],
        secrets: [
          {
            secret: 'gh-build',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
          },
        ],
        hash: 'h1',
      }),
    )
    .catch((error: unknown) => error);

  expect({
    failure,
    detailReads: ctx.host.calls.filter((call) => call.startsWith('readGrantDetails')),
  }).toMatchObject({
    failure: { code: 'host_unavailable', message: expect.stringContaining('grantScopes') },
    detailReads: [],
  });
});

test('it leaves a github-app grant a failed rebind kept at the scope the host held', async () => {
  const ctx = await setupTest();

  await ctx.createScopedHost('all');

  await ctx.host.createGrant('atc-s1', 'gh-build', {
    kind: 'github-app',
    owner: 'acme',
    repositories: ['widgets'],
  });

  ctx.host.setIdentity({
    name: 'atc-runtime',
    scope: 'manage',
    hosts: ['atc-*'],
    grantable: ['gh-build', 'zeta'],
  });

  // Recreated after the token was made, so the token's list no longer covers it and the VM host
  // refuses its grant.
  ctx.host.createSecret('zeta', 'custom', []);
  ctx.host.removeSecret('zeta');
  ctx.host.createSecret('zeta', 'custom', []);

  await ctx.binder
    .updateBinding(
      ctx.host,
      toSessionID('s1'),
      buildMockAuthBinding({
        profiles: ['github-build', 'zeta'],
        secrets: [
          {
            secret: 'gh-build',
            kind: 'github-app',
            rules: [],
            scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
          },
          { secret: 'zeta', kind: 'custom', rules: [] },
        ],
        hash: 'h2',
      }),
    )
    .catch(() => null);

  const grants = await ctx.host.readGrantDetails('atc-s1');

  expect(grants).toStrictEqual([
    {
      secret: 'gh-build',
      scope: { kind: 'github-app', owner: 'acme', repositories: ['widgets'] },
      filter: null,
    },
  ]);
});
