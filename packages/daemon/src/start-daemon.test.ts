import { Database } from 'bun:sqlite';
import { expect, jest, mock, onTestFinished, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { LOCAL_TARGET, collectPrincipals, collectTargets } from '@atc/config';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockAgentProfile } from '@atc/plugin-api/test-utils/build-mock-agent-profile';
import { encodeCursor } from '@atc/protocol';
import { buildMockRestartResult } from '@atc/protocol/test-utils/build-mock-restart-result';
import { openRawDaemonClient } from '@atc/protocol/test-utils/open-raw-daemon-client';
import { spawnNamedSession } from '@atc/protocol/test-utils/spawn-named-session';
import { subscribeToSocketLines } from '@atc/protocol/test-utils/subscribe-to-socket-lines';
import { trySendRequest } from '@atc/protocol/test-utils/try-send-request';
import { PROTOCOL_V, decodeMessage } from '@atc/protocol/wire';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { seedLaterEpochSessionOwner } from '@atc/store/test-utils/seed-later-epoch-session-owner';
import { seedTargetlessCompletedIdempotencyKeys } from '@atc/store/test-utils/seed-targetless-completed-idempotency-keys';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import type { DaemonEvent } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { startDaemon } from './start-daemon';
import { buildMockExecutionTarget } from './test-utils/build-mock-execution-target';
import { buildStubAttentionAdapter } from './test-utils/build-stub-attention-adapter';
import { buildStubHarnessAdapter } from './test-utils/build-stub-harness-adapter';
import { buildStubHostHold } from './test-utils/build-stub-host-hold';
import { buildStubLocalProvider } from './test-utils/build-stub-local-provider';
import { buildStubMemoryProvider } from './test-utils/build-stub-memory-provider';
import type { StubMemoryHarness } from './test-utils/build-stub-memory-provider';
import { buildStubMessageBridges } from './test-utils/build-stub-message-bridges';
import { buildStubTargets } from './test-utils/build-stub-targets';
import { buildTestLogSpec } from './test-utils/build-test-log-spec';
import { startTestDaemon } from './test-utils/start-test-daemon';

function setupTest() {
  const harnesses: string[] = [];

  return {
    harnesses,
    startDaemon: () =>
      startTestDaemon({
        prefix: 'atc-daemon-',
        options: () => ({ adapter: buildMockAgentAdapter() }),
      }),
  };
}

test('it refuses a client a spawn without a target when the local target holds other options and the config has no principals', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets({ local: { provider: 'local-pty', shell: 'zsh' } }, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  await expect(
    daemon.client.sendRequest('session.spawn', { cwd: daemon.directory }, 'client-a'),
  ).rejects.toMatchObject({ code: 'target_forbidden', data: { target: 'local' } });
});

test('it hides from a client a session on a local target that holds other options when the config has no principals', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets({ local: { provider: 'local-pty', shell: 'zsh' } }, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  const idSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const id = String(getRecord(idSpawned, 'session')['id']);

  await expect(
    daemon.client.sendRequest('session.get', { session: id }, 'client-a'),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it lists a client no session on a local target that holds other options when the config has no principals', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets({ local: { provider: 'local-pty', shell: 'zsh' } }, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const listed = await daemon.client.sendRequest('session.list', {}, 'client-a');

  expect(listed).toStrictEqual({ sessions: [] });
  expect(ctx.harnesses).toStrictEqual(['local']);
});

test('it gives a client the implicit local target when the config has no targets or principals', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(undefined, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory },
    'client-a',
  );

  const listed = await daemon.client.sendRequest('session.list', {}, 'client-a');

  expect(listed).toMatchObject({ sessions: [{ id: getRecord(spawned, 'session')['id'] }] });
  expect(ctx.harnesses).toStrictEqual(['local']);
});

test.each([
  ['a principal the config does not hold', 'client-c'],
  ['a principal granted an empty list', 'client-b'],
])('it lists %s no target and no session', async (_label, principal) => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          'client-a': { targets: ['local', 'box'] },
          'client-b': { targets: [] },
        }).principals,
      };
    },
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const listed = await daemon.client.sendRequest('session.list', {}, principal);
  const agents = await daemon.client.sendRequest('agents.list', {}, principal);

  expect(listed).toStrictEqual({ sessions: [] });
  expect(agents).toMatchObject({ targets: [], spawnDefaults: { target: null } });
});

test.each([
  ['session.get', {}],
  ['session.read', {}],
  ['session.screen', {}],
  ['session.attach', { cols: 80, rows: 24 }],
  ['session.input', { data: 'go\r' }],
  ['session.submit', { text: 'go' }],
  ['session.message', { from: 'remote', text: 'hello' }],
  ['session.kill', {}],
  ['session.forget', {}],
  ['session.forget', { confirmToken: 'a-token' }],
  ['session.update', { name: 'renamed' }],
  ['session.update', { pinned: true }],
  ['session.update', { parent: null }],
  ['session.ack', {}],
  ['session.adopt', { cols: 80, rows: 24 }],
  ['session.eject', { prompt: 'carry on' }],
  ['session.resumeCommand', {}],
  ['session.tap', {}],
  ['session.resize', { cols: 80, rows: 24 }],
  ['session.detach', {}],
  ['message.ack', { message: 'a-message' }],
  ['events.read', { waitMs: 0 }],
] as const)(
  'it answers %s with %j for a session on a target outside the principal as for a session that does not exist',
  async (method, params) => {
    const ctx = setupTest();

    const daemon = await startTestDaemon({
      options: () => {
        const targets = collectTargets(
          { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
          undefined,
        );

        return {
          adapter: buildStubAttentionAdapter(),
          targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
          defaultTarget: targets.defaultTarget,
          targetErrors: targets.errors,
          principals: collectPrincipals({
            narrow: { targets: ['local'] },
            wide: { targets: ['local', 'box'] },
          }).principals,
        };
      },
    });

    const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'box',
      resume: `a-${randomUUID()}`,
    });

    const hidden = String(getRecord(hiddenSpawned, 'session')['id']);
    const missing = randomUUID();

    await daemon.sendHookLines({ atcId: hidden, event: 'UserPromptSubmit', payload: {} });

    await waitFor(async () => {
      const owner = await daemon.client.sendRequest('events.read', { session: hidden, waitMs: 0 });

      expect(JSON.stringify(owner)).toContain(hidden);
    });

    const answered = await trySendRequest(
      () => daemon.client.sendRequest(method, { ...params, session: hidden }, 'narrow'),
      hidden,
    );

    const unknown = await trySendRequest(
      () => daemon.client.sendRequest(method, { ...params, session: missing }, 'narrow'),
      missing,
    );

    const listed = await daemon.client.sendRequest('session.list');

    expect(answered).toStrictEqual(unknown);

    expect(listed).toStrictEqual({
      sessions: expect.toIncludeSamePartialMembers(
        [hidden].map((id) => ({
          id,
          name: basename(daemon.directory),
          alive: true,
          pinned: false,
        })),
      ),
    });

    expect(ctx.harnesses).toStrictEqual(['box']);
  },
);

test('it answers a spawn under a session on a target outside the principal as under a session that does not exist', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);
  const missing = randomUUID();

  await daemon.sendHookLines({ atcId: hidden, event: 'UserPromptSubmit', payload: {} });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { session: hidden, waitMs: 0 });

    expect(JSON.stringify(owner)).toContain(hidden);
  });

  const answered = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent: hidden },
        'narrow',
      ),
    hidden,
  );

  const unknown = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent: missing },
        'narrow',
      ),
    missing,
  );

  const listed = await daemon.client.sendRequest('session.list');

  expect(answered).toStrictEqual(unknown);

  expect(listed).toStrictEqual({
    sessions: expect.toIncludeSamePartialMembers(
      [hidden].map((id) => ({ id, name: basename(daemon.directory), alive: true, pinned: false })),
    ),
  });

  expect(ctx.harnesses).toStrictEqual(['box']);
});

test.each([
  ['session.get', {}],
  ['session.read', {}],
  ['session.screen', {}],
  ['session.attach', { cols: 80, rows: 24 }],
  ['session.input', { data: 'go\r' }],
  ['session.submit', { text: 'go' }],
  ['session.message', { from: 'remote', text: 'hello' }],
  ['session.kill', {}],
  ['session.forget', {}],
  ['session.forget', { confirmToken: 'a-token' }],
  ['session.update', { name: 'renamed' }],
  ['session.update', { pinned: true }],
  ['session.update', { parent: null }],
  ['session.ack', {}],
  ['session.adopt', { cols: 80, rows: 24 }],
  ['session.eject', { prompt: 'carry on' }],
  ['session.resumeCommand', {}],
  ['session.tap', {}],
  ['session.resize', { cols: 80, rows: 24 }],
  ['session.detach', {}],
  ['message.ack', { message: 'a-message' }],
  ['events.read', { waitMs: 0 }],
] as const)(
  'it answers %s with %j for a parent whose sub-session is on a target outside the principal as for a session that does not exist',
  async (method, params) => {
    const ctx = setupTest();

    const daemon = await startTestDaemon({
      options: () => {
        const targets = collectTargets(
          { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
          undefined,
        );

        return {
          adapter: buildStubAttentionAdapter(),
          targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
          defaultTarget: targets.defaultTarget,
          targetErrors: targets.errors,
          principals: collectPrincipals({
            narrow: { targets: ['local'] },
            wide: { targets: ['local', 'box'] },
          }).principals,
        };
      },
    });

    const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'local',
      resume: `a-${randomUUID()}`,
    });

    const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

    const childSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'box',
      resume: `a-${randomUUID()}`,
      parent: hidden,
    });

    const child = String(getRecord(childSpawned, 'session')['id']);
    const missing = randomUUID();

    await daemon.sendHookLines({ atcId: hidden, event: 'UserPromptSubmit', payload: {} });

    await waitFor(async () => {
      const owner = await daemon.client.sendRequest('events.read', { session: hidden, waitMs: 0 });

      expect(JSON.stringify(owner)).toContain(hidden);
    });

    const answered = await trySendRequest(
      () => daemon.client.sendRequest(method, { ...params, session: hidden }, 'narrow'),
      hidden,
    );

    const unknown = await trySendRequest(
      () => daemon.client.sendRequest(method, { ...params, session: missing }, 'narrow'),
      missing,
    );

    const listed = await daemon.client.sendRequest('session.list');

    expect(answered).toStrictEqual(unknown);

    expect(listed).toStrictEqual({
      sessions: expect.toIncludeSamePartialMembers(
        [hidden, child].map((id) => ({
          id,
          name: basename(daemon.directory),
          alive: true,
          pinned: false,
        })),
      ),
    });

    expect(ctx.harnesses).toStrictEqual(['local', 'box']);
  },
);

test('it answers a spawn under a parent whose sub-session is on a target outside the principal as under a session that does not exist', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent: hidden,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);
  const missing = randomUUID();

  await daemon.sendHookLines({ atcId: hidden, event: 'UserPromptSubmit', payload: {} });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { session: hidden, waitMs: 0 });

    expect(JSON.stringify(owner)).toContain(hidden);
  });

  const answered = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent: hidden },
        'narrow',
      ),
    hidden,
  );

  const unknown = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent: missing },
        'narrow',
      ),
    missing,
  );

  const listed = await daemon.client.sendRequest('session.list');

  expect(answered).toStrictEqual(unknown);

  expect(listed).toStrictEqual({
    sessions: expect.toIncludeSamePartialMembers(
      [hidden, child].map((id) => ({
        id,
        name: basename(daemon.directory),
        alive: true,
        pinned: false,
      })),
    ),
  });

  expect(ctx.harnesses).toStrictEqual(['local', 'box']);
});

test.each([
  ['session.get', {}],
  ['session.read', {}],
  ['session.screen', {}],
  ['session.attach', { cols: 80, rows: 24 }],
  ['session.input', { data: 'go\r' }],
  ['session.submit', { text: 'go' }],
  ['session.message', { from: 'remote', text: 'hello' }],
  ['session.kill', {}],
  ['session.forget', {}],
  ['session.forget', { confirmToken: 'a-token' }],
  ['session.update', { name: 'renamed' }],
  ['session.update', { pinned: true }],
  ['session.update', { parent: null }],
  ['session.ack', {}],
  ['session.adopt', { cols: 80, rows: 24 }],
  ['session.eject', { prompt: 'carry on' }],
  ['session.resumeCommand', {}],
  ['session.tap', {}],
  ['session.resize', { cols: 80, rows: 24 }],
  ['session.detach', {}],
  ['message.ack', { message: 'a-message' }],
  ['events.read', { waitMs: 0 }],
] as const)(
  'it answers %s with %j for a sub-session whose parent is on a target outside the principal as for a session that does not exist',
  async (method, params) => {
    const ctx = setupTest();

    const daemon = await startTestDaemon({
      options: () => {
        const targets = collectTargets(
          { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
          undefined,
        );

        return {
          adapter: buildStubAttentionAdapter(),
          targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
          defaultTarget: targets.defaultTarget,
          targetErrors: targets.errors,
          principals: collectPrincipals({
            narrow: { targets: ['local'] },
            wide: { targets: ['local', 'box'] },
          }).principals,
        };
      },
    });

    const rootSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'box',
      resume: `a-${randomUUID()}`,
    });

    const root = String(getRecord(rootSpawned, 'session')['id']);

    const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'local',
      resume: `a-${randomUUID()}`,
      parent: root,
    });

    const hidden = String(getRecord(hiddenSpawned, 'session')['id']);
    const missing = randomUUID();

    await daemon.sendHookLines({ atcId: hidden, event: 'UserPromptSubmit', payload: {} });

    await waitFor(async () => {
      const owner = await daemon.client.sendRequest('events.read', { session: hidden, waitMs: 0 });

      expect(JSON.stringify(owner)).toContain(hidden);
    });

    const answered = await trySendRequest(
      () => daemon.client.sendRequest(method, { ...params, session: hidden }, 'narrow'),
      hidden,
    );

    const unknown = await trySendRequest(
      () => daemon.client.sendRequest(method, { ...params, session: missing }, 'narrow'),
      missing,
    );

    const listed = await daemon.client.sendRequest('session.list');

    expect(answered).toStrictEqual(unknown);

    expect(listed).toStrictEqual({
      sessions: expect.toIncludeSamePartialMembers(
        [root, hidden].map((id) => ({
          id,
          name: basename(daemon.directory),
          alive: true,
          pinned: false,
        })),
      ),
    });

    expect(ctx.harnesses).toStrictEqual(['box', 'local']);
  },
);

test('it answers a spawn under a sub-session whose parent is on a target outside the principal as under a session that does not exist', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const rootSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const root = String(getRecord(rootSpawned, 'session')['id']);

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
    parent: root,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);
  const missing = randomUUID();

  await daemon.sendHookLines({ atcId: hidden, event: 'UserPromptSubmit', payload: {} });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { session: hidden, waitMs: 0 });

    expect(JSON.stringify(owner)).toContain(hidden);
  });

  const answered = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent: hidden },
        'narrow',
      ),
    hidden,
  );

  const unknown = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent: missing },
        'narrow',
      ),
    missing,
  );

  const listed = await daemon.client.sendRequest('session.list');

  expect(answered).toStrictEqual(unknown);

  expect(listed).toStrictEqual({
    sessions: expect.toIncludeSamePartialMembers(
      [root, hidden].map((id) => ({
        id,
        name: basename(daemon.directory),
        alive: true,
        pinned: false,
      })),
    ),
  });

  expect(ctx.harnesses).toStrictEqual(['box', 'local']);
});

test('it answers permission.respond for a request of a session outside the principal as for an unknown request', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const events: DaemonEvent[] = [];

  daemon.client.onEvent = (event) => {
    events.push(event);
  };

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  await daemon.sendHookLines({ atcId: hidden, event: 'Notification', payload: {} });

  await waitFor(() => {
    expect(events).toPartiallyContain({ ev: 'PermissionRequested', sessionID: hidden });
  });

  const request = z
    .object({ request: z.string() })
    .parse(events.find((event) => event.ev === 'PermissionRequested')).request;

  const missing = randomUUID();

  const answered = await trySendRequest(
    () => daemon.client.sendRequest('permission.respond', { request, decision: 'allow' }, 'narrow'),
    request,
  );

  const unknown = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'permission.respond',
        { request: missing, decision: 'allow' },
        'narrow',
      ),
    missing,
  );

  expect(answered).toStrictEqual(unknown);
});

test('it lists a principal only the directories of spawns on targets it may use', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const boxDir = join(daemon.directory, 'on-box');
  const localDir = join(daemon.directory, 'on-local');

  mkdirSync(boxDir);
  mkdirSync(localDir);

  await daemon.client.sendRequest('session.spawn', { cwd: boxDir, target: 'box' });
  await daemon.client.sendRequest('session.spawn', { cwd: localDir, target: 'local' });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('dirs.list');

    expect(owner).toStrictEqual({ dirs: [localDir, boxDir] });
  });

  const listed = await daemon.client.sendRequest('dirs.list', {}, 'narrow');

  expect(listed).toStrictEqual({ dirs: [localDir] });
});

test('it lists a principal only the fleet entries of sessions on targets it may use', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('fleet.list');

    expect(owner).toMatchObject({
      fleet: expect.toIncludeSameMembers([
        expect.objectContaining({ sessionID: shown }),
        expect.objectContaining({ sessionID: hidden }),
      ]),
    });
  });

  const listed = await daemon.client.sendRequest('fleet.list', {}, 'narrow');

  expect(listed).toStrictEqual({ fleet: [expect.objectContaining({ sessionID: shown })] });
});

test('it keeps the events of a hidden session from a principal whose exited session holds the same agent session id', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const earlier = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: agentSessionID,
  });

  await daemon.client.sendRequest('session.kill', {
    session: getRecord(earlier, 'session')['id'],
  });

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'box-only detail',
    },
  });

  await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'box secret message',
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain('box secret message');
  });

  const read = await daemon.client.sendRequest('events.read', { waitMs: 0 }, 'narrow');

  expect(read).toStrictEqual({ events: [], more: false, cursor: expect.anything() });
});

test('it keeps the messages of a hidden session from a principal whose exited session holds the same agent session id', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const earlier = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: agentSessionID,
  });

  await daemon.client.sendRequest('session.kill', {
    session: getRecord(earlier, 'session')['id'],
  });

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'box-only detail',
    },
  });

  const sent = await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'box secret message',
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain('box secret message');
  });

  const answered = await trySendRequest(
    () => daemon.client.sendRequest('message.get', { message: sent['message'] }, 'narrow'),
    String(sent['message']),
  );

  const unknown = await trySendRequest(
    () => daemon.client.sendRequest('message.get', { message: 'no-such-message' }, 'narrow'),
    'no-such-message',
  );

  expect(answered).toStrictEqual(unknown);
});

test('it keeps the events of a hidden session from the full trail of a principal whose live session resumes the same agent session', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  const own = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local' },
    'narrow',
  );

  const shown = String(getRecord(own, 'session')['id']);

  await daemon.sendHookLines({
    atcId: shown,
    event: 'SessionStart',
    payload: { session_id: agentSessionID },
  });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: shown });

    expect(read).toMatchObject({ session: { agentSessionID } });
  });

  await daemon.sendHookLines({
    atcId: shown,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'local detail',
    },
  });

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'box-only detail',
    },
  });

  await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'box secret message',
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain('box secret message');
  });

  const all = await daemon.client.sendRequest('events.read', { waitMs: 0 }, 'narrow');

  expect(all).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: shown,
        name: expect.toBeString(),
        kind: 'started',
        detail: null,
      },
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: shown,
        name: expect.toBeString(),
        kind: 'blocked',
        detail: 'local detail',
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });

  expect(JSON.stringify(all)).not.toInclude(hidden);
});

test('it keeps the events of a hidden session from the trail a principal reads for its own session that resumes the same agent session', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  const own = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local' },
    'narrow',
  );

  const shown = String(getRecord(own, 'session')['id']);

  await daemon.sendHookLines({
    atcId: shown,
    event: 'SessionStart',
    payload: { session_id: agentSessionID },
  });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: shown });

    expect(read).toMatchObject({ session: { agentSessionID } });
  });

  await daemon.sendHookLines({
    atcId: shown,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'local detail',
    },
  });

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'box-only detail',
    },
  });

  await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'box secret message',
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain('box secret message');
  });

  const filtered = await daemon.client.sendRequest(
    'events.read',
    { session: shown, waitMs: 0 },
    'narrow',
  );

  expect(filtered).toStrictEqual({
    events: [
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: shown,
        name: expect.toBeString(),
        kind: 'started',
        detail: null,
      },
      {
        cursor: expect.toBeString(),
        at: expect.toBeNumber(),
        session: shown,
        name: expect.toBeString(),
        kind: 'blocked',
        detail: 'local detail',
      },
    ],
    cursor: expect.toBeString(),
    more: false,
  });
});

test('it keeps the messages of a hidden session from a principal whose live session resumes the same agent session', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  const own = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local' },
    'narrow',
  );

  const shown = String(getRecord(own, 'session')['id']);

  await daemon.sendHookLines({
    atcId: shown,
    event: 'SessionStart',
    payload: { session_id: agentSessionID },
  });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: shown });

    expect(read).toMatchObject({ session: { agentSessionID } });
  });

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'box-only detail',
    },
  });

  const sent = await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'box secret message',
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain('box secret message');
  });

  const answered = await trySendRequest(
    () => daemon.client.sendRequest('message.get', { message: sent['message'] }, 'narrow'),
    String(sent['message']),
  );

  const unknown = await trySendRequest(
    () => daemon.client.sendRequest('message.get', { message: 'no-such-message' }, 'narrow'),
    'no-such-message',
  );

  expect(answered).toStrictEqual(unknown);
});

test('it keeps the activity of a hidden session out of the last activity of a principal session that resumes the same agent session', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  const own = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local' },
    'narrow',
  );

  const shown = String(getRecord(own, 'session')['id']);

  await daemon.sendHookLines({
    atcId: shown,
    event: 'SessionStart',
    payload: { session_id: agentSessionID },
  });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: shown });

    expect(read).toMatchObject({ session: { agentSessionID } });
  });

  const before = await daemon.client.sendRequest('session.get', { session: shown }, 'narrow');

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Notification',
    payload: {
      session_id: agentSessionID,
      message: 'box-only detail',
    },
  });

  await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'box secret message',
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain('box secret message');
  });

  const got = await daemon.client.sendRequest('session.get', { session: shown }, 'narrow');

  expect(got['lastActivityAt']).toBe(before['lastActivityAt']);
});

test("it lists a principal no message of a hidden session that one turn answered with its own session's", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  const own = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local' },
    'narrow',
  );

  const shown = String(getRecord(own, 'session')['id']);

  await daemon.sendHookLines({
    atcId: shown,
    event: 'SessionStart',
    payload: { session_id: agentSessionID },
  });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: shown });

    expect(read).toMatchObject({ session: { agentSessionID } });
  });

  const toHidden = await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'box secret message',
  });

  const toShown = await daemon.client.sendRequest('session.message', {
    session: shown,
    text: 'local message',
  });

  await daemon.sendHookLines({
    atcId: shown,
    event: 'Note',
    payload: {
      kind: 'answered',
      messages: [toHidden['message'], toShown['message']],
      answer: 'both',
      turn: 't-1',
    },
  });

  await waitFor(async () => {
    const got = await daemon.client.sendRequest('message.get', { message: toShown['message'] });

    expect(got['status']).toBe('answered');
  });

  const ownerGot = await daemon.client.sendRequest('message.get', { message: toShown['message'] });

  const principalGot = await daemon.client.sendRequest(
    'message.get',
    { message: toShown['message'] },
    'narrow',
  );

  expect(ownerGot).toMatchObject({ turn: 't-1', answeredWith: [toHidden['message']] });
  expect(principalGot).toMatchObject({ turn: 't-1', answeredWith: [] });
});

test('it keeps the activity of a forgotten hidden session out of a principal session that shares its agent session id', async () => {
  const ctx = setupTest();
  const clock = buildStubClock(1_700_000_000_000);

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        clock,
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const earlier = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: agentSessionID,
  });

  const shown = String(getRecord(earlier, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: shown });

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  const before = await daemon.client.sendRequest('session.get', { session: shown }, 'narrow');

  // A leak of the hidden session's event would change what the principal reads, because it lands a minute after anything the shown session holds.
  clock.advance(60_000);

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Notification',
    payload: { session_id: agentSessionID },
  });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain(hidden);
  });

  await daemon.client.sendRequest('session.kill', { session: hidden });
  await daemon.client.sendRequest('session.kill', { session: hidden });

  const after = await daemon.client.sendRequest('session.get', { session: shown }, 'narrow');

  expect(after['lastActivityAt']).toBe(before['lastActivityAt']);
});

test.each([
  ['a parent whose sub-session is on a target outside the principal', ['local', 'box']],
  ['a sub-session whose parent is on a target outside the principal', ['box', 'local']],
])(
  'it leaves the whole tree of %s out of the lists and the trail',
  async (_label, [rootTarget = 'local', childTarget = 'local']) => {
    const ctx = setupTest();

    const daemon = await startTestDaemon({
      options: () => {
        const targets = collectTargets(
          { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
          undefined,
        );

        return {
          adapter: buildStubAttentionAdapter(),
          targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
          defaultTarget: targets.defaultTarget,
          targetErrors: targets.errors,
          principals: collectPrincipals({
            narrow: { targets: ['local'] },
            wide: { targets: ['local', 'box'] },
          }).principals,
        };
      },
    });

    const shownSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'local',
      resume: `a-${randomUUID()}`,
    });

    const shown = String(getRecord(shownSpawned, 'session')['id']);

    const rootSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: rootTarget,
      resume: `a-${randomUUID()}`,
    });

    const root = String(getRecord(rootSpawned, 'session')['id']);

    const childSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: childTarget,
      resume: `a-${randomUUID()}`,
      parent: root,
    });

    const child = String(getRecord(childSpawned, 'session')['id']);

    await daemon.sendHookLines({ atcId: root, event: 'UserPromptSubmit', payload: {} });
    await daemon.sendHookLines({ atcId: child, event: 'UserPromptSubmit', payload: {} });
    await daemon.sendHookLines({ atcId: shown, event: 'UserPromptSubmit', payload: {} });

    await waitFor(async () => {
      const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });
      const fleet = await daemon.client.sendRequest('fleet.list');

      expect(JSON.stringify(owner)).toIncludeMultiple([root, child, shown]);
      expect(getRecord(fleet, 'fleet')).toHaveLength(3);
    });

    const listed = await daemon.client.sendRequest('session.list', {}, 'narrow');
    const fleet = await daemon.client.sendRequest('fleet.list', {}, 'narrow');
    const read = await daemon.client.sendRequest('events.read', { waitMs: 0 }, 'narrow');

    expect(listed).toStrictEqual({ sessions: [expect.objectContaining({ id: shown })] });
    expect(fleet).toStrictEqual({ fleet: [expect.objectContaining({ sessionID: shown })] });
    expect(JSON.stringify(read)).toInclude(shown);
    expect(JSON.stringify(listed)).not.toInclude(root);
    expect(JSON.stringify(fleet)).not.toInclude(root);
    expect(JSON.stringify(read)).not.toInclude(root);
    expect(JSON.stringify(listed)).not.toInclude(child);
    expect(JSON.stringify(fleet)).not.toInclude(child);
    expect(JSON.stringify(read)).not.toInclude(child);
  },
);

test.each([
  ['a parent whose sub-session is on a target outside the principal', ['local', 'box']],
  ['a sub-session whose parent is on a target outside the principal', ['box', 'local']],
])(
  'it pushes a principal connection no event of the tree of %s',
  async (_label, [rootTarget = 'local', childTarget = 'local']) => {
    const ctx = setupTest();

    const daemon = await startTestDaemon({
      options: () => {
        const targets = collectTargets(
          { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
          undefined,
        );

        return {
          adapter: buildStubAttentionAdapter(),
          targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
          defaultTarget: targets.defaultTarget,
          targetErrors: targets.errors,
          principals: collectPrincipals({
            narrow: { targets: ['local'] },
            wide: { targets: ['local', 'box'] },
          }).principals,
        };
      },
    });

    const rootSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: rootTarget,
      resume: `a-${randomUUID()}`,
    });

    const root = String(getRecord(rootSpawned, 'session')['id']);

    const childSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: childTarget,
      resume: `a-${randomUUID()}`,
      parent: root,
    });

    const child = String(getRecord(childSpawned, 'session')['id']);

    const client = await daemon.openClient({ principal: 'narrow' });

    const events: DaemonEvent[] = [];

    client.onEvent = (event) => {
      events.push(event);
    };

    const shownSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'local',
      resume: `a-${randomUUID()}`,
    });

    const shown = String(getRecord(shownSpawned, 'session')['id']);

    await daemon.sendHookLines({ atcId: root, event: 'Notification', payload: {} });
    await daemon.sendHookLines({ atcId: child, event: 'Notification', payload: {} });
    await daemon.client.sendRequest('session.update', { session: root, name: 'renamed' });
    await daemon.client.sendRequest('session.kill', { session: root });
    await daemon.client.sendRequest('session.kill', { session: root });
    await daemon.client.sendRequest('session.kill', { session: shown });
    await daemon.client.sendRequest('session.kill', { session: shown });

    await waitFor(() => {
      expect(events).toPartiallyContain({ ev: 'SessionRemoved', sessionID: shown });
    });

    expect(
      events.filter((event) => event.ev === 'SessionAdded').map((event) => event.session),
    ).toPartiallyContain({ id: shown });

    expect(JSON.stringify(events)).not.toInclude(root);
    expect(JSON.stringify(events)).not.toInclude(child);
  },
);

test('it shows a principal a parent leaving when an out-of-reach sub-session joins it as when the owner forgets it', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const forgotHarnesses: string[] = [];

  const forgot = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: forgotHarnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const joinedParentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const joinedParent = String(getRecord(joinedParentSpawned, 'session')['id']);

  const forgotParentSpawned = await forgot.client.sendRequest('session.spawn', {
    cwd: forgot.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const forgotParent = String(getRecord(forgotParentSpawned, 'session')['id']);

  await forgot.client.sendRequest('session.kill', { session: forgotParent });

  const joinedClient = await daemon.openClient({ principal: 'narrow' });
  const forgotClient = await forgot.openClient({ principal: 'narrow' });

  const joinedEvents: DaemonEvent[] = [];
  const forgotEvents: DaemonEvent[] = [];

  joinedClient.onEvent = (event) => {
    joinedEvents.push(event);
  };

  forgotClient.onEvent = (event) => {
    forgotEvents.push(event);
  };

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent: joinedParent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  await forgot.client.sendRequest('session.forget', { session: forgotParent });

  await waitFor(() => {
    expect(joinedEvents).toPartiallyContain({ ev: 'SessionRemoved' });
    expect(forgotEvents).toPartiallyContain({ ev: 'SessionRemoved' });
  });

  await waitFor(async () => {
    const fleet = await forgot.client.sendRequest('fleet.list');

    expect(fleet).toStrictEqual({ fleet: [] });
  });

  const joinedSessions = await joinedClient.sendRequest('session.list');
  const joinedFleet = await joinedClient.sendRequest('fleet.list');
  const forgotSessions = await forgotClient.sendRequest('session.list');
  const forgotFleet = await forgotClient.sendRequest('fleet.list');

  expect(JSON.stringify(forgotEvents).replaceAll(forgotParent, '<parent>')).toBe(
    JSON.stringify(joinedEvents).replaceAll(joinedParent, '<parent>'),
  );

  expect(JSON.stringify(forgotSessions).replaceAll(forgotParent, '<parent>')).toBe(
    JSON.stringify(joinedSessions).replaceAll(joinedParent, '<parent>'),
  );

  expect(JSON.stringify(forgotFleet).replaceAll(forgotParent, '<parent>')).toBe(
    JSON.stringify(joinedFleet).replaceAll(joinedParent, '<parent>'),
  );

  expect(forgotEvents).toStrictEqual([{ ev: 'SessionRemoved', sessionID: forgotParent }]);
  expect(forgotSessions).toStrictEqual({ sessions: [] });
  expect(forgotFleet).toStrictEqual({ fleet: [] });
  expect(JSON.stringify(joinedEvents)).not.toInclude(child);
  expect(JSON.stringify(joinedSessions)).not.toInclude(child);
  expect(JSON.stringify(joinedFleet)).not.toInclude(child);
});

test('it pushes a principal that sees the whole tree only the removal of a forgotten parent', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  const client = await daemon.openClient({ principal: 'wide' });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await daemon.client.sendRequest('session.forget', { session: parent });

  const listed = await client.sendRequest('session.list');

  await waitFor(() => {
    expect(events).toPartiallyContain({ ev: 'SessionRemoved', sessionID: parent });
  });

  expect(events.filter((event) => event.ev === 'SessionRemoved')).toStrictEqual([
    { ev: 'SessionRemoved', sessionID: parent },
  ]);

  expect(events.filter((event) => event.ev === 'SessionAdded')).toBeEmpty();
  expect(listed).toMatchObject({ sessions: [{ id: child, alive: true }] });
  expect(JSON.stringify(listed)).not.toInclude(parent);
});

test('it takes the inbox tap from a principal connection whose tapped session leaves its view', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const client = await daemon.openClient({ principal: 'narrow' });

  const events: DaemonEvent[] = [];
  const ownerEvents: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  daemon.client.onEvent = (event) => {
    ownerEvents.push(event);
  };

  await client.sendRequest('session.tap', { session: parent });

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  await waitFor(() => {
    expect(events).toPartiallyContain({ ev: 'SessionRemoved', sessionID: parent });
  });

  await daemon.client.sendRequest('session.forget', { session: child });

  await waitFor(() => {
    expect(events).toPartiallyContain({ ev: 'SessionAdded' });
  });

  await daemon.client.sendRequest('session.message', {
    session: parent,
    text: 'for the tap',
  });

  await daemon.client.sendRequest('session.tap', { session: parent });

  await waitFor(() => {
    expect(ownerEvents).toPartiallyContain({ ev: 'InboxMessage', text: 'for the tap' });
  });

  expect(events).not.toPartiallyContain({ ev: 'InboxMessage' });
});

test('it hides from a principal a restored sub-session of a hidden parent', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const hiddenParentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hiddenParent = String(getRecord(hiddenParentSpawned, 'session')['id']);

  const hiddenChildSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
    parent: hiddenParent,
  });

  const hiddenChild = String(getRecord(hiddenChildSpawned, 'session')['id']);

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({
        narrow: { targets: ['local'] },
        wide: { targets: ['local', 'box'] },
      }).principals,
    };
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  const owner = await daemon.client.sendRequest('session.list');
  const listed = await daemon.client.sendRequest('session.list', {}, 'narrow');
  const fleet = await daemon.client.sendRequest('fleet.list', {}, 'narrow');

  expect(owner).toMatchObject({
    sessions: expect.toIncludeAllPartialMembers([{ id: hiddenChild, parent: hiddenParent }]),
  });

  expect(listed).toMatchObject({ sessions: [{ id: shown }] });
  expect(fleet).toMatchObject({ fleet: [{ sessionID: shown }] });
});

test('it kills only the sub-sessions a principal could see when the kill began', async () => {
  const host = buildStubHostHold();
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, {
          spawned: ctx.harnesses,
          hosts: {
            local: {
              capabilities: { suspend: true },
              suspendHost: host.waitForRelease,
            },
          },
        }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  host.startHold();

  // A held host operation would keep the daemon's stop waiting.
  const releaseHost = registerTestCleanup(() => {
    host.release();
  });

  const killed = daemon.client.sendRequest('session.kill', { session: parent }, 'narrow');

  await host.entered;

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  releaseHost();

  await killed;

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({
    sessions: expect.toIncludeAllPartialMembers([
      { id: parent, alive: false },
      { id: child, alive: true, parent },
    ]),
  });
});

test('it spawns a principal that may see the parent beside the sub-session it asks for', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local', parent: child },
    'wide',
  );

  expect(getRecord(spawned, 'session')['parent']).toBe(parent);
});

test('it lets a principal forget a session on a target it may use', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  const forgotten = await daemon.client.sendRequest('session.forget', { session: shown }, 'narrow');

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  await expect(daemon.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });
});

test('it answers a forget of a dead session with a dead sub-session out of reach as for a session that does not exist, forgetting nothing', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);
  const missing = randomUUID();

  await daemon.client.sendRequest('session.kill', { session: parent });

  const answered = await trySendRequest(
    () => daemon.client.sendRequest('session.forget', { session: parent }, 'narrow'),
    parent,
  );

  const unknown = await trySendRequest(
    () => daemon.client.sendRequest('session.forget', { session: missing }, 'narrow'),
    missing,
  );

  const listed = await daemon.client.sendRequest('session.list');

  expect(answered).toStrictEqual(unknown);

  expect(listed).toMatchObject({
    sessions: [
      { id: parent, alive: false },
      { id: child, alive: false },
    ],
  });
});

test('it leaves the events of a session outside the principal out of an unfiltered read', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ 'client-a': { targets: ['local'] } }).principals,
      };
    },
  });

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  await daemon.sendHookLines({ atcId: hidden, event: 'UserPromptSubmit', payload: {} });
  await daemon.sendHookLines({ atcId: shown, event: 'UserPromptSubmit', payload: {} });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    expect(JSON.stringify(owner)).toContain(hidden);
  });

  const read = await daemon.client.sendRequest('events.read', { waitMs: 0 }, 'client-a');

  expect(JSON.stringify(read)).not.toContain(hidden);
  expect(JSON.stringify(read)).toContain(shown);
});

test('it answers a note of a session outside the principal as a note that does not exist', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ 'client-a': { targets: ['local'] } }).principals,
      };
    },
  });

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Note',
    payload: { kind: 'note', label: 'l', text: 'secret plan' },
  });

  const eventEntry = z.object({ cursor: z.string() });
  const eventList = z.object({ events: z.tuple([eventEntry], z.unknown()) });

  const event = await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    return eventList.parse(owner).events[0];
  });

  const cursor = event.cursor;
  const missing = encodeCursor({ kind: 'events', id: 999_999 });

  const owner = await daemon.client.sendRequest('note.get', { note: cursor });

  const answered = await trySendRequest(
    () => daemon.client.sendRequest('note.get', { note: cursor }, 'client-a'),
    cursor,
  );

  const unknown = await trySendRequest(
    () => daemon.client.sendRequest('note.get', { note: missing }, 'client-a'),
    missing,
  );

  expect(owner).toMatchObject({ session: hidden, text: 'secret plan' });
  expect(answered).toStrictEqual(unknown);
});

test('it answers an answer read of a session outside the principal as an answer that does not exist', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ 'client-a': { targets: ['local'] } }).principals,
      };
    },
  });

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  const sent = await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'what is the release plan?',
  });

  await daemon.sendHookLines({
    atcId: hidden,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer: 'secret release plan' },
  });

  const answeredEntry = z.object({ cursor: z.string(), kind: z.literal('message-answered') });
  const eventList = z.object({ events: z.array(z.unknown()) });

  const event = await waitFor(async () => {
    const owner = await daemon.client.sendRequest('events.read', { waitMs: 0 });

    const found = eventList
      .parse(owner)
      .events.find((entry) => answeredEntry.safeParse(entry).success);

    return answeredEntry.parse(found);
  });

  const cursor = event.cursor;
  const missing = encodeCursor({ kind: 'events', id: 999_999 });

  const owner = await daemon.client.sendRequest('answer.get', { answer: cursor });

  const refused = await trySendRequest(
    () => daemon.client.sendRequest('answer.get', { answer: cursor }, 'client-a'),
    cursor,
  );

  const unknown = await trySendRequest(
    () => daemon.client.sendRequest('answer.get', { answer: missing }, 'client-a'),
    missing,
  );

  expect(owner).toMatchObject({ session: hidden, text: 'secret release plan' });
  expect(refused).toStrictEqual(unknown);
});

test('it gives a principal the answer of a session it may see', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ 'client-a': { targets: ['local'] } }).principals,
      };
    },
  });

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  const sent = await daemon.client.sendRequest('session.message', {
    session: shown,
    text: 'what is the release plan?',
  });

  await daemon.sendHookLines({
    atcId: shown,
    event: 'Note',
    payload: { kind: 'answered', message: sent['message'], answer: 'open release plan' },
  });

  const answeredEntry = z.object({ cursor: z.string(), kind: z.literal('message-answered') });
  const eventList = z.object({ events: z.array(z.unknown()) });

  const event = await waitFor(async () => {
    const read = await daemon.client.sendRequest('events.read', { waitMs: 0 }, 'client-a');

    const found = eventList
      .parse(read)
      .events.find((entry) => answeredEntry.safeParse(entry).success);

    return answeredEntry.parse(found);
  });

  const answer = await daemon.client.sendRequest(
    'answer.get',
    { answer: event.cursor },
    'client-a',
  );

  expect(answer).toMatchObject({ session: shown, text: 'open release plan', complete: true });
});

test('it gives a principal the note of a session it may see', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ 'client-a': { targets: ['local'] } }).principals,
      };
    },
  });

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  await daemon.sendHookLines({
    atcId: shown,
    event: 'Note',
    payload: { kind: 'note', label: 'l', text: 'open plan' },
  });

  const eventEntry = z.object({ cursor: z.string() });
  const eventList = z.object({ events: z.tuple([eventEntry], z.unknown()) });

  const event = await waitFor(async () => {
    const read = await daemon.client.sendRequest('events.read', { waitMs: 0 }, 'client-a');

    return eventList.parse(read).events[0];
  });

  const note = await daemon.client.sendRequest('note.get', { note: event.cursor }, 'client-a');

  expect(note).toMatchObject({ session: shown, text: 'open plan', complete: true });
});

test('it names a note by the session that sent it, never a hidden session that resumes the same agent session', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const moved = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(moved, 'session')['id']);

  const own = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local' },
    'narrow',
  );

  const shown = String(getRecord(own, 'session')['id']);

  await daemon.sendHookLines({
    atcId: shown,
    event: 'SessionStart',
    payload: { session_id: agentSessionID },
  });

  await waitFor(async () => {
    const read = await daemon.client.sendRequest('session.get', { session: shown });

    expect(read).toMatchObject({ session: { agentSessionID } });
  });

  await daemon.sendHookLines({
    atcId: shown,
    event: 'Note',
    payload: { kind: 'note', label: 'l', text: 'open plan' },
  });

  const eventEntry = z.object({ cursor: z.string() });
  const eventList = z.object({ events: z.tuple([eventEntry, eventEntry], z.unknown()) });

  const event = await waitFor(async () => {
    const read = await daemon.client.sendRequest('events.read', { waitMs: 0 }, 'narrow');

    return eventList.parse(read).events[1];
  });

  const note = await daemon.client.sendRequest('note.get', { note: event.cursor }, 'narrow');

  expect(note).toMatchObject({ session: shown, text: 'open plan' });
  expect(JSON.stringify(note)).not.toInclude(hidden);
});

test('it narrows a request on an owner connection to the principal it acts as', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  const narrow = await daemon.client.sendRequest('session.list', {}, 'narrow');
  const wide = await daemon.client.sendRequest('session.list', {}, 'wide');

  expect(narrow).toMatchObject({ sessions: [{ id: shown }] });
  expect(getRecord(narrow, 'sessions')).toHaveLength(1);
  expect(wide).toMatchObject({ sessions: [{ id: shown }, { id: hidden }] });
});

test('it lists a connection only the reach of the principal it acts as when a request asks for a wider one', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const client = await daemon.openClient({ principal: 'narrow' });
  const own = await client.sendRequest('session.list');
  const widened = await client.sendRequest('session.list', {}, 'wide');

  expect(own).toMatchObject({ sessions: [{ id: shown }] });
  expect(getRecord(own, 'sessions')).toHaveLength(1);
  expect(widened).toStrictEqual(own);
  expect(ctx.harnesses).toStrictEqual(['local', 'box']);
});

test('it refuses a connection a spawn on a target only a wider principal than its own may use', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const client = await daemon.openClient({ principal: 'narrow' });

  await expect(
    client.sendRequest('session.spawn', { cwd: daemon.directory, target: 'box' }, 'wide'),
  ).rejects.toMatchObject({ code: 'target_forbidden', data: { target: 'box' } });

  await expect(client.sendRequest('daemon.ping')).resolves.toStrictEqual({});

  expect(ctx.harnesses).toStrictEqual([]);
});

test.each([
  { label: 'a skill inside', named: 'pinned/review' },
  { label: 'every skill of', named: 'pinned/*' },
  { label: 'a skill folder that is', named: 'pinned' },
])(
  "it gives a principal's spawn on a remote target $label the target's skillsRoots",
  async (row) => {
    const skills: (readonly string[] | undefined)[] = [];

    const daemon = await startTestDaemon({
      options: (paths) => {
        mkdirSync(join(paths.directory, 'pinned/review'), { recursive: true });
        writeFileSync(join(paths.directory, 'pinned/review/SKILL.md'), '# Review');
        writeFileSync(join(paths.directory, 'pinned/SKILL.md'), '# Pinned');

        return {
          adapter: buildMockAgentAdapter({
            profile: buildMockAgentProfile({
              spawnOptions: {
                skills: {
                  supported: true,
                  values: null,
                  examples: [],
                  default: null,
                  backendEffect: null,
                  note: null,
                },
              },
            }),
            planSpawn: (opts) => {
              skills.push(opts.skills);

              return { bin: 'sleep', args: ['30'] };
            },
          }),
          targets: [
            {
              ...buildMockExecutionTarget({
                id: 'box',
                provider: buildStubMemoryProvider({
                  kind: 'vm',
                  remote: true,
                  guest: { directory: '/guest/atc', atc: null },
                }),
              }),
              skillsRoots: [join(paths.directory, 'pinned')],
            },
          ],
          principals: collectPrincipals({ narrow: { targets: ['box'] } }).principals,
        };
      },
    });

    const client = await daemon.openClient({ principal: 'narrow' });

    const skill = join(daemon.directory, row.named);

    await client.sendRequest('session.spawn', { cwd: '/srv/work', target: 'box', skills: [skill] });

    expect(skills).toStrictEqual([[skill]]);
  },
);

test.each([
  { label: 'outside its skillsRoots', target: { skillsRoots: ['/srv/pinned'] } },
  { label: 'when it sets no skillsRoots', target: {} },
])(
  "it refuses a principal's spawn on a remote target a skill $label before it reads the folder",
  async (row) => {
    const daemon = await startTestDaemon({
      options: () => ({
        adapter: buildMockAgentAdapter({
          profile: buildMockAgentProfile({
            spawnOptions: {
              skills: {
                supported: true,
                values: null,
                examples: [],
                default: null,
                backendEffect: null,
                note: null,
              },
            },
          }),
        }),
        targets: [
          {
            ...buildMockExecutionTarget({
              id: 'box',
              provider: buildStubMemoryProvider({ kind: 'vm', remote: true }),
            }),
            ...row.target,
          },
        ],
        principals: collectPrincipals({ narrow: { targets: ['box'] } }).principals,
      }),
    });

    const client = await daemon.openClient({ principal: 'narrow' });

    await expect(
      client.sendRequest('session.spawn', {
        cwd: '/srv/work',
        target: 'box',
        skills: ['/srv/pinned-elsewhere/missing'],
      }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
  },
);

test.each(['daemon.quit', 'fleet.restore'])(
  'it refuses a principal connection %s',
  async (method) => {
    const ctx = setupTest();

    const daemon = await startTestDaemon({
      options: () => {
        const targets = collectTargets(
          { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
          undefined,
        );

        return {
          adapter: buildStubAttentionAdapter(),
          targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
          defaultTarget: targets.defaultTarget,
          targetErrors: targets.errors,
          principals: collectPrincipals({
            narrow: { targets: ['local'] },
            wide: { targets: ['local', 'box'] },
          }).principals,
        };
      },
    });

    const client = await daemon.openClient({ principal: 'narrow' });

    await expect(client.sendRequest(method)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(client.sendRequest('daemon.ping')).resolves.toStrictEqual({});
  },
);

test('it pushes a principal connection only the events of sessions it may see', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ narrow: { targets: ['local'] } }).principals,
      };
    },
  });

  const client = await daemon.openClient({ principal: 'narrow' });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  const shownSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const shown = String(getRecord(shownSpawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: shown });
  await daemon.client.sendRequest('session.kill', { session: shown });

  await waitFor(() => {
    expect(events).toPartiallyContain({ ev: 'SessionRemoved', sessionID: shown });
  });

  const added = events.filter((event) => event.ev === 'SessionAdded');

  expect(added).toMatchObject([{ session: { id: shown } }]);
  expect(JSON.stringify(events)).not.toContain(hidden);
});

test('it refuses a handshake whose principal it cannot read', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(undefined, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ narrow: { targets: ['local'] } }).principals,
      };
    },
  });

  const client = await openRawDaemonClient(daemon.socketPath);

  onTestFinished(() => {
    client.stop();
  });

  await expect(
    client.sendRequest('daemon.hello', {
      client: 'atc/test-build',
      auth: { scheme: 'none' },
      principal: 5,
    }),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it answers message.get for a message of a session outside the principal as for an unknown message', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ 'client-a': { targets: ['local'] } }).principals,
      };
    },
  });

  const hiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const hidden = String(getRecord(hiddenSpawned, 'session')['id']);

  const sent = await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'hello',
  });

  const messageID = String(sent['message']);
  const missing = `m-${randomUUID()}`;

  const owner = await daemon.client.sendRequest('message.get', { message: messageID });

  const answered = await trySendRequest(
    () => daemon.client.sendRequest('message.get', { message: messageID }, 'client-a'),
    messageID,
  );

  const unknown = await trySendRequest(
    () => daemon.client.sendRequest('message.get', { message: missing }, 'client-a'),
    missing,
  );

  expect(owner).toMatchObject({ message: messageID, session: hidden });
  expect(answered).toStrictEqual(unknown);
});

test('it gives each principal a session of its own under the same idempotency key', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(undefined, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  const first = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-a',
  );

  const other = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-b',
  );

  const firstID = getRecord(first, 'session')['id'];
  const otherID = getRecord(other, 'session')['id'];

  invariant(typeof firstID === 'string' && typeof otherID === 'string', 'a spawn held no id');

  expect(otherID).not.toBe(firstID);
  expect(ctx.harnesses).toStrictEqual(['local', 'local']);
});

test("it answers a principal's retry under its idempotency key with its own session when another principal holds the same key", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(undefined, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  const first = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-a',
  );

  await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-b',
  );

  const retried = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-a',
  );

  expect(getRecord(retried, 'session')['id']).toBe(getRecord(first, 'session')['id']);
  expect(ctx.harnesses).toStrictEqual(['local', 'local']);
});

test("it refuses a principal's retry under its idempotency key with another payload", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(undefined, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  const otherDir = join(daemon.directory, 'other');

  mkdirSync(otherDir);

  await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-a',
  );

  await expect(
    daemon.client.sendRequest(
      'session.spawn',
      { cwd: otherDir, idempotencyKey: 'k-1' },
      'client-a',
    ),
  ).rejects.toMatchObject({ code: 'idempotency_conflict' });
});

test("it keeps a principal connection out of another principal's idempotency keys", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(undefined, undefined);

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals(undefined).principals,
      };
    },
  });

  const owned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-b',
  );

  const client = await daemon.openClient({ principal: 'client-a' });

  const reached = await client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, idempotencyKey: 'k-1' },
    'client-b',
  );

  const ownedID = getRecord(owned, 'session')['id'];
  const reachedID = getRecord(reached, 'session')['id'];

  invariant(typeof ownedID === 'string' && typeof reachedID === 'string', 'a spawn held no id');

  expect(reachedID).not.toBe(ownedID);
  expect(ctx.harnesses).toStrictEqual(['local', 'local']);
});

test('it answers a kill of a session with a sub-session out of reach as for a session that does not exist, killing nothing', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);
  const missing = randomUUID();

  const answered = await trySendRequest(
    () => daemon.client.sendRequest('session.kill', { session: parent }, 'narrow'),
    parent,
  );

  const unknown = await trySendRequest(
    () => daemon.client.sendRequest('session.kill', { session: missing }, 'narrow'),
    missing,
  );

  const listed = await daemon.client.sendRequest('session.list');

  expect(answered).toStrictEqual(unknown);

  expect(listed).toMatchObject({
    sessions: [
      { id: parent, alive: true },
      { id: child, alive: true },
    ],
  });
});

test.each([
  ['the owner', undefined],
  ['a principal that may use every target in it', 'wide'],
])('it lets %s kill a session together with its sub-sessions', async (_label, principal) => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: parent }, principal);

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({
    sessions: [
      { id: parent, alive: false },
      { id: child, alive: false },
    ],
  });
});

test('it answers a second kill of a dead session with a dead sub-session out of reach as for a session that does not exist, removing nothing', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: parent });

  const refused = daemon.client.sendRequest('session.kill', { session: parent }, 'narrow');

  await Promise.allSettled([refused]);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(refused).rejects.toMatchObject({ code: 'no_such_session' });

  expect(listed).toMatchObject({
    sessions: [
      { id: parent, alive: false },
      { id: child, alive: false },
    ],
  });
});

test('it answers a second kill that would move a live sub-session out of reach as for a session that does not exist, moving nothing', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: parent });
  await daemon.client.sendRequest('session.adopt', { session: child, cols: 80, rows: 24 });

  const refused = daemon.client.sendRequest('session.kill', { session: parent }, 'narrow');

  await Promise.allSettled([refused]);

  const listed = await daemon.client.sendRequest('session.list');

  await expect(refused).rejects.toMatchObject({ code: 'no_such_session' });

  expect(listed).toMatchObject({
    sessions: [
      { id: parent, alive: false },
      { id: child, alive: true, parent },
    ],
  });
});

test.each([
  ['a pin', { pinned: true }],
  ['a rename', { name: 'renamed' }],
])(
  'it answers %s of a session with a sub-session out of reach as for a session that does not exist, changing nothing',
  async (_label, change) => {
    const ctx = setupTest();

    const daemon = await startTestDaemon({
      options: () => {
        const targets = collectTargets(
          { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
          undefined,
        );

        return {
          adapter: buildStubAttentionAdapter(),
          targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
          defaultTarget: targets.defaultTarget,
          targetErrors: targets.errors,
          principals: collectPrincipals({
            narrow: { targets: ['local'] },
            wide: { targets: ['local', 'box'] },
          }).principals,
        };
      },
    });

    const parentSpawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'local',
      resume: `a-${randomUUID()}`,
    });

    const parent = String(getRecord(parentSpawned, 'session')['id']);

    await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      target: 'box',
      resume: `a-${randomUUID()}`,
      parent,
    });

    const refused = daemon.client.sendRequest(
      'session.update',
      { session: parent, ...change },
      'narrow',
    );

    await Promise.allSettled([refused]);

    const listed = await daemon.client.sendRequest('session.list');

    await expect(refused).rejects.toMatchObject({ code: 'no_such_session' });

    expect(listed).toMatchObject({
      sessions: [{ id: parent, name: basename(daemon.directory), pinned: false }, {}],
    });
  },
);

test('it refuses the replay of a held spawn key once the grant no longer reaches its target', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'box', idempotencyKey: 'k-1' },
    'wide',
  );

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({
        narrow: { targets: ['local'] },
        wide: { targets: ['local'] },
      }).principals,
    };
  });

  const replayed = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'box', idempotencyKey: 'k-1' },
        'wide',
      ),
    'k-1',
  );

  const fresh = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'box', idempotencyKey: 'k-1' },
        'narrow',
      ),
    'k-1',
  );

  expect(replayed).toStrictEqual(fresh);
  expect(replayed).toMatchObject({ error: { code: 'target_forbidden' } });
  expect(ctx.harnesses).toStrictEqual(['box']);
});

test("it refuses the replay of a held spawn key once its session's tree leaves the principal's reach", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local', idempotencyKey: 'k-1' },
    'narrow',
  );

  const parent = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const replayed = daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local', idempotencyKey: 'k-1' },
    'narrow',
  );

  await expect(replayed).rejects.toThrowWithMessage(
    AtcError,
    "this client may not use execution target 'local'. Grant it to the client under principals in config.json and restart the daemon",
  );

  await expect(replayed).rejects.toHaveProperty('code', 'target_forbidden');
  await expect(replayed).rejects.toHaveProperty('data', { target: 'local' });

  expect(ctx.harnesses).toStrictEqual(['local', 'box']);
});

test("it refuses the replay of a held spawn key after a restart once its stored tree leaves the principal's reach", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local', idempotencyKey: 'k-1' },
    'narrow',
  );

  const parent = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({
        narrow: { targets: ['local'] },
        wide: { targets: ['local', 'box'] },
      }).principals,
    };
  });

  const replayed = daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local', idempotencyKey: 'k-1' },
    'narrow',
  );

  await Promise.allSettled([replayed]);

  const listed = await daemon.client.sendRequest('session.list', {});

  expect(listed).toStrictEqual({ sessions: [] });

  await expect(replayed).rejects.toThrowWithMessage(
    AtcError,
    "this client may not use execution target 'local'. Grant it to the client under principals in config.json and restart the daemon",
  );

  await expect(replayed).rejects.toHaveProperty('code', 'target_forbidden');
  await expect(replayed).rejects.toHaveProperty('data', { target: 'local' });

  expect(ctx.harnesses).toStrictEqual(['local', 'box']);
});

test("it answers a principal's long poll on a session whose tree leaves its reach as a poll on a session that never existed", async () => {
  const ctx = setupTest();
  const clock = buildStubClock(1_700_000_000_000);

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        clock,
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);
  const missing = randomUUID();

  await daemon.client.sendRequest('session.tap', { session: parent });

  const first = await daemon.client.sendRequest(
    'events.read',
    { session: parent, waitMs: 0 },
    'narrow',
  );

  const cursor = first['cursor'];

  const poll = trySendRequest(
    () =>
      daemon.client.sendRequest('events.read', { session: parent, cursor, waitMs: 1000 }, 'narrow'),
    parent,
  );

  await waitFor(() => {
    expect(daemon.daemon.countEventWaiters()).toBe(1);
  });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  await daemon.client.sendRequest('session.message', {
    session: parent,
    text: 'hidden message',
  });

  // The poll answers at its deadline, so the test moves the stub clock past it.
  clock.advance(1000);

  const answered = await poll;

  const unknown = await trySendRequest(
    () =>
      daemon.client.sendRequest('events.read', { session: missing, cursor, waitMs: 0 }, 'narrow'),
    missing,
  );

  expect(answered).toStrictEqual(unknown);
  expect(JSON.stringify(answered)).not.toInclude('hidden message');
});

test("it keeps a hidden session's messages from a principal tapping a session that shares its agent session id", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const agentSessionID = `a-${randomUUID()}`;

  const hiddenSpawn = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: agentSessionID,
  });

  const shownSpawn = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: agentSessionID,
  });

  const hidden = String(getRecord(hiddenSpawn, 'session')['id']);
  const shown = String(getRecord(shownSpawn, 'session')['id']);

  await daemon.client.sendRequest('session.tap', { session: hidden });

  const sent = await daemon.client.sendRequest('session.message', {
    session: hidden,
    text: 'hidden message',
  });

  const message = String(sent['message']);

  const client = await daemon.openClient({ principal: 'narrow' });

  const events: DaemonEvent[] = [];

  client.onEvent = (event) => {
    events.push(event);
  };

  await client.sendRequest('session.tap', { session: shown });

  await daemon.client.sendRequest('session.message', {
    session: shown,
    text: 'shown message',
  });

  await waitFor(() => {
    expect(events).toPartiallyContain({ ev: 'InboxMessage' });
  });

  const acked = await trySendRequest(
    () => client.sendRequest('message.ack', { session: shown, message }),
    message,
  );

  const unknown = await trySendRequest(
    () => client.sendRequest('message.ack', { session: shown, message: 'm-unknown' }),
    'm-unknown',
  );

  const owner = await daemon.client.sendRequest('message.get', { message });

  expect(events.filter((event) => event.ev === 'InboxMessage')).toMatchObject([
    { sessionID: shown, text: 'shown message' },
  ]);

  expect(acked).toStrictEqual(unknown);
  expect(owner).toMatchObject({ status: 'queued' });
});

test('it refuses a principal an adopt of a session whose tree leaves its reach while the host wakes', async () => {
  const host = buildStubHostHold();
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, {
          spawned: ctx.harnesses,
          hosts: {
            local: {
              prepareHost: host.waitForRelease,
            },
          },
        }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);
  const missing = randomUUID();

  await daemon.client.sendRequest('session.kill', { session: parent });

  host.startHold();

  // A held host operation would keep the daemon's stop waiting.
  const releaseHost = registerTestCleanup(() => {
    host.release();
  });

  const adopted = trySendRequest(
    () =>
      daemon.client.sendRequest('session.adopt', { session: parent, cols: 80, rows: 24 }, 'narrow'),
    parent,
  );

  await host.entered;

  const childSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  const child = String(getRecord(childSpawned, 'session')['id']);

  releaseHost();

  const answered = await adopted;

  const unknown = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.adopt',
        { session: missing, cols: 80, rows: 24 },
        'narrow',
      ),
    missing,
  );

  const listed = await daemon.client.sendRequest('session.list');

  expect(answered).toStrictEqual(unknown);
  expect(ctx.harnesses).toStrictEqual(['local', 'box']);

  expect(listed).toMatchObject({
    sessions: expect.toIncludeAllPartialMembers([
      { id: parent, alive: false, lastMsg: 'killed' },
      { id: child, alive: true },
    ]),
  });
});

test('it refuses a principal a spawn under a parent whose tree leaves its reach while the host wakes', async () => {
  const host = buildStubHostHold();
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, {
          spawned: ctx.harnesses,
          hosts: {
            local: {
              prepareHost: host.waitForRelease,
            },
          },
        }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const parentSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const parent = String(getRecord(parentSpawned, 'session')['id']);
  const missing = randomUUID();

  host.startHold();

  // A held host operation would keep the daemon's stop waiting.
  const releaseHost = registerTestCleanup(() => {
    host.release();
  });

  const spawned = trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent },
        'narrow',
      ),
    parent,
  );

  await host.entered;

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
    parent,
  });

  releaseHost();

  const answered = await spawned;

  const unknown = await trySendRequest(
    () =>
      daemon.client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'local', parent: missing },
        'narrow',
      ),
    missing,
  );

  const listed = await daemon.client.sendRequest('session.list');

  expect(answered).toStrictEqual(unknown);
  expect(ctx.harnesses).toStrictEqual(['local', 'box']);
  expect(getRecord(listed, 'sessions')).toHaveLength(2);
});

test('it answers the replay of a held spawn key with its session while the grant still reaches it', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const first = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'box', idempotencyKey: 'k-1' },
    'wide',
  );

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({
        narrow: { targets: ['local'] },
        wide: { targets: ['local', 'box'] },
      }).principals,
    };
  });

  const replayed = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'box', idempotencyKey: 'k-1' },
    'wide',
  );

  expect(getRecord(replayed, 'session')['id']).toBe(getRecord(first, 'session')['id']);
  expect(ctx.harnesses).toStrictEqual(['box']);
});

test("it refuses a narrow connection a spawn on a wider principal's target, with no session and no replay", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'box', idempotencyKey: 'k-1' },
    'wide',
  );

  const client = await daemon.openClient({ principal: 'narrow' });

  const refused = await trySendRequest(
    () =>
      client.sendRequest(
        'session.spawn',
        { cwd: daemon.directory, target: 'box', idempotencyKey: 'k-1' },
        'wide',
      ),
    'k-1',
  );

  expect(refused).toStrictEqual({
    error: {
      code: 'target_forbidden',
      message:
        "this client may not use execution target 'box'. Grant it to the client under principals in config.json and restart the daemon",
      data: { target: 'box' },
    },
  });

  expect(ctx.harnesses).toStrictEqual(['box']);
});

test('it runs one spawn for one key on a principal connection, whatever principal each request acts as', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const client = await daemon.openClient({ principal: 'wide' });

  const first = await client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local', idempotencyKey: 'k-1' },
    'wide',
  );

  const second = await client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, target: 'local', idempotencyKey: 'k-1' },
    'narrow',
  );

  expect(getRecord(second, 'session')['id']).toBe(getRecord(first, 'session')['id']);
  expect(ctx.harnesses).toStrictEqual(['local']);
});

test("it refuses the replay of a forgotten session's spawn key once its target holds another identity", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
      };
    },
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, name: 'secret-work', target: 'box', idempotencyKey: 'k-1' },
    'ci',
  );

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.kill', { session: id });

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 3 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
    };
  });

  const replayed = daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, name: 'secret-work', target: 'box', idempotencyKey: 'k-1' },
    'ci',
  );

  await expect(replayed).rejects.toThrowWithMessage(
    AtcError,
    "this client may not use execution target 'box'. Grant it to the client under principals in config.json and restart the daemon",
  );

  await expect(replayed).rejects.toHaveProperty('code', 'target_forbidden');
  await expect(replayed).rejects.toHaveProperty('data', { target: 'box' });

  expect(ctx.harnesses).toStrictEqual(['box']);
});

test("it answers the replay of a forgotten session's spawn key with its session while its target holds the same identity", async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
      };
    },
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, name: 'secret-work', target: 'box', idempotencyKey: 'k-1' },
    'ci',
  );

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.kill', { session: id });

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
    };
  });

  const replayed = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, name: 'secret-work', target: 'box', idempotencyKey: 'k-1' },
    'ci',
  );

  expect(replayed).toMatchObject({ session: { id, name: 'secret-work' } });
  expect(ctx.harnesses).toStrictEqual(['box']);
});

test('it refuses a principal the replay of a held spawn key that records no target', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
      };
    },
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, name: 'secret-work', target: 'box', idempotencyKey: 'k-1' },
    'ci',
  );

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.kill', { session: id });

  await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    idempotencyKey: 'k-owner',
  });

  await daemon.stop();

  await seedTargetlessCompletedIdempotencyKeys({ dbPath: daemon.dbPath });

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
    };
  });

  const replayed = daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, name: 'secret-work', target: 'box', idempotencyKey: 'k-1' },
    'ci',
  );

  await expect(replayed).rejects.toThrowWithMessage(
    AtcError,
    "this client may not use execution target 'box'. Grant it to the client under principals in config.json and restart the daemon",
  );

  await expect(replayed).rejects.toHaveProperty('code', 'target_forbidden');
  await expect(replayed).rejects.toHaveProperty('data', { target: 'box' });

  expect(ctx.harnesses).toStrictEqual(['box', 'box']);
});

test('it answers the owner the replay of a held spawn key that records no target', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
      };
    },
  });

  const spawned = await daemon.client.sendRequest(
    'session.spawn',
    { cwd: daemon.directory, name: 'secret-work', target: 'box', idempotencyKey: 'k-1' },
    'ci',
  );

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.kill', { session: id });

  const owned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    idempotencyKey: 'k-owner',
  });

  await daemon.stop();

  await seedTargetlessCompletedIdempotencyKeys({ dbPath: daemon.dbPath });

  await daemon.restart(() => {
    const targets = collectTargets(
      { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
      undefined,
    );

    return {
      adapter: buildStubAttentionAdapter(),
      targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
      defaultTarget: targets.defaultTarget,
      targetErrors: targets.errors,
      principals: collectPrincipals({ ci: { targets: ['box'] } }).principals,
    };
  });

  const ownerReplayed = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    idempotencyKey: 'k-owner',
  });

  expect(getRecord(ownerReplayed, 'session')['id']).toBe(getRecord(owned, 'session')['id']);
  expect(ctx.harnesses).toStrictEqual(['box', 'box']);
});

test('it lists a principal its sessions in the order it gets when no hidden session sits among them', async () => {
  const ctx = setupTest();

  const daemon = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: ctx.harnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const cleanHarnesses: string[] = [];

  const clean = await startTestDaemon({
    options: () => {
      const targets = collectTargets(
        { local: { provider: 'local-pty' }, box: { provider: 'local-pty', size: 2 } },
        undefined,
      );

      return {
        adapter: buildStubAttentionAdapter(),
        targets: buildStubTargets(targets.targets, { spawned: cleanHarnesses }),
        defaultTarget: targets.defaultTarget,
        targetErrors: targets.errors,
        principals: collectPrincipals({
          narrow: { targets: ['local'] },
          wide: { targets: ['local', 'box'] },
        }).principals,
      };
    },
  });

  const mixedFirstSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const mixedFirst = String(getRecord(mixedFirstSpawned, 'session')['id']);

  const pinnedHiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const pinnedHidden = String(getRecord(pinnedHiddenSpawned, 'session')['id']);

  const mixedSecondSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const mixedSecond = String(getRecord(mixedSecondSpawned, 'session')['id']);

  const needyHiddenSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'box',
    resume: `a-${randomUUID()}`,
  });

  const needyHidden = String(getRecord(needyHiddenSpawned, 'session')['id']);

  const mixedThirdSpawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const mixedThird = String(getRecord(mixedThirdSpawned, 'session')['id']);

  const cleanFirstSpawned = await clean.client.sendRequest('session.spawn', {
    cwd: clean.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const cleanFirst = String(getRecord(cleanFirstSpawned, 'session')['id']);

  const cleanSecondSpawned = await clean.client.sendRequest('session.spawn', {
    cwd: clean.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const cleanSecond = String(getRecord(cleanSecondSpawned, 'session')['id']);

  const cleanThirdSpawned = await clean.client.sendRequest('session.spawn', {
    cwd: clean.directory,
    target: 'local',
    resume: `a-${randomUUID()}`,
  });

  const cleanThird = String(getRecord(cleanThirdSpawned, 'session')['id']);

  await daemon.client.sendRequest('session.update', { session: pinnedHidden, pinned: true });
  await daemon.sendHookLines({ atcId: needyHidden, event: 'Notification', payload: {} });

  await waitFor(async () => {
    const owner = await daemon.client.sendRequest('session.list');

    expect(owner).toMatchObject({
      sessions: expect.toIncludeAllPartialMembers([
        { id: pinnedHidden, pinned: true },
        { id: needyHidden, state: 'blocked' },
      ]),
    });
  });

  const mixedLabels = new Map([
    [mixedFirst, 'first'],
    [mixedSecond, 'second'],
    [mixedThird, 'third'],
  ]);

  const cleanLabels = new Map([
    [cleanFirst, 'first'],
    [cleanSecond, 'second'],
    [cleanThird, 'third'],
  ]);

  const mixedListed = await daemon.client.sendRequest('session.list', {}, 'narrow');
  const mixedFleet = await daemon.client.sendRequest('fleet.list', {}, 'narrow');
  const cleanListed = await clean.client.sendRequest('session.list', {}, 'narrow');
  const cleanFleet = await clean.client.sendRequest('fleet.list', {}, 'narrow');

  const sessionEntry = z.object({ id: z.string() });
  const fleetEntry = z.object({ sessionID: z.string() });
  const sessionList = z.object({ sessions: z.array(sessionEntry) });
  const fleetList = z.object({ fleet: z.array(fleetEntry) });

  const mixedSessionOrder = sessionList
    .parse(mixedListed)
    .sessions.map((x) => mixedLabels.get(x.id));

  const mixedFleetOrder = fleetList
    .parse(mixedFleet)
    .fleet.map((x) => mixedLabels.get(x.sessionID));

  const cleanSessionOrder = sessionList
    .parse(cleanListed)
    .sessions.map((x) => cleanLabels.get(x.id));

  const cleanFleetOrder = fleetList
    .parse(cleanFleet)
    .fleet.map((x) => cleanLabels.get(x.sessionID));

  expect(cleanSessionOrder).toIncludeSameMembers(['first', 'second', 'third']);
  expect(cleanFleetOrder).toIncludeSameMembers(['first', 'second', 'third']);
  expect(mixedSessionOrder).toStrictEqual(cleanSessionOrder);
  expect(mixedFleetOrder).toStrictEqual(cleanFleetOrder);
});

test('it counts a client connection while it is open', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  expect(daemon.daemon.countClients()).toBe(1);
});

test('it stops counting a client connection once it closes', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  daemon.client.stop();

  await waitFor(() => {
    expect(daemon.daemon.countClients()).toBe(0);
  });
});

test('it answers daemon.ping after the handshake', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const pong = await daemon.client.sendRequest('daemon.ping');

  expect(pong).toStrictEqual({});
});

test('it lists no sessions on a fresh daemon', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const list = await daemon.client.sendRequest('session.list');

  expect(list).toStrictEqual({ sessions: [] });
});

test('it answers session.kill for an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.kill', { session: 'nope' }),
  ).rejects.toMatchObject({
    code: 'no_such_session',
  });
});

test('it stops a live session and its sub-sessions on a stop-only kill', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const parent = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    parent,
    cols: 80,
    rows: 24,
  });

  const child = getRecord(spawned, 'session')['id'];

  const answer = await daemon.client.sendRequest('session.kill', {
    session: parent,
    stopOnly: true,
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(answer).toStrictEqual({ stopped: true });

  expect(listed).toStrictEqual({
    sessions: [
      expect.objectContaining({ id: parent, alive: false }),
      expect.objectContaining({ id: child, alive: false }),
    ],
  });
});

test('it leaves an exited session in the list on a stop-only kill', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await daemon.client.sendRequest('session.kill', { session: id, stopOnly: true });

  const again = await daemon.client.sendRequest('session.kill', { session: id, stopOnly: true });
  const listed = await daemon.client.sendRequest('session.list');

  expect(again).toStrictEqual({ stopped: false });
  expect(listed).toStrictEqual({ sessions: [expect.objectContaining({ id, alive: false })] });
});

test('it removes an exited session on a second kill without stopOnly', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const first = await daemon.client.sendRequest('session.kill', { session: id });
  const second = await daemon.client.sendRequest('session.kill', { session: id });
  const listed = await daemon.client.sendRequest('session.list');

  expect(first).toStrictEqual({});
  expect(second).toStrictEqual({});
  expect(listed).toStrictEqual({ sessions: [] });
});

test('it answers a stop-only kill of an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.kill', { session: 'nope', stopOnly: true }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it answers session.ack for an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(daemon.client.sendRequest('session.ack', { session: 'nope' })).rejects.toMatchObject(
    {
      code: 'no_such_session',
    },
  );
});

test('it answers session.screen for an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.screen', { session: 'nope' }),
  ).rejects.toMatchObject({
    code: 'no_such_session',
  });
});

test('it answers session.resumeCommand for an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.resumeCommand', { session: 'nope' }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it rejects session.spawn without a cwd as bad_args', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(daemon.client.sendRequest('session.spawn', {})).rejects.toMatchObject({
    code: 'bad_args',
  });
});

test('it reports agent claude when session.spawn omits agent', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const ok = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  expect(ok['session']).toMatchObject({ agent: 'claude' });
});

test('it answers session.spawn with an unknown parent as no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      parent: 'ghost',
      cols: 80,
      rows: 24,
    }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it nests a spawn under its parent', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const top = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const topID = getRecord(top, 'session')['id'];

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    parent: topID,
    cols: 80,
    rows: 24,
  });

  expect(child['session']).toMatchObject({ parent: topID });
});

test('it lands a spawn under a sub-session beside that sub-session, under its parent', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const top = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const topID = getRecord(top, 'session')['id'];

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    parent: topID,
    cols: 80,
    rows: 24,
  });

  const grandchild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    parent: getRecord(child, 'session')['id'],
    cols: 80,
    rows: 24,
  });

  expect(grandchild['session']).toMatchObject({ parent: topID });
});

test('it pins a sub-session on its own', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const top = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const child = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    parent: getRecord(top, 'session')['id'],
    cols: 80,
    rows: 24,
  });

  const childID = getRecord(child, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: childID, pinned: true });

  await expect(
    daemon.client.sendRequest('session.get', { session: childID }),
  ).resolves.toMatchObject({
    session: { id: childID, pinned: true },
  });
});

test('it refuses session.spawn with agent grok as unsupported and records no session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawn = daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'grok',
  });

  await Promise.allSettled([spawn]);

  const list = await daemon.client.sendRequest('session.list');
  const fleet = await daemon.client.sendRequest('fleet.list');

  await expect(spawn).rejects.toMatchObject({ code: 'unsupported' });

  expect(list).toStrictEqual({ sessions: [] });
  expect(fleet).toStrictEqual({ fleet: [] });
});

test('it rejects session.spawn with an unregistered agent id as unsupported', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, agent: 'gemini' }),
  ).rejects.toMatchObject({ code: 'unsupported' });
});

test('it rejects session.spawn with an empty agent id as bad_args', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, agent: '' }),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it broadcasts SessionAttached with the session descriptor when a client attaches', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const actor = await daemon.openClient();

  const sessionID = await spawnNamedSession(
    (method, params) => actor.sendRequest(method, params),
    'focus-me',
    daemon.directory,
  );

  await actor.sendRequest('session.attach', { session: sessionID, cols: 80, rows: 24 });

  const event = await waitFor(() => {
    const found = daemon.events.find((daemonEvent) => daemonEvent.ev === 'SessionAttached');

    invariant(found !== undefined, 'no SessionAttached yet');

    return found;
  });

  expect(event).toMatchObject({
    ev: 'SessionAttached',
    session: {
      id: sessionID,
      name: 'focus-me',
      cwd: daemon.directory,
      agent: 'claude',
      mode: 'pty',
      alive: true,
    },
  });
});

test('it broadcasts SessionDetached when an attached client detaches', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const actor = await daemon.openClient();

  const sessionID = await spawnNamedSession(
    (method, params) => actor.sendRequest(method, params),
    'focus-me',
    daemon.directory,
  );

  await actor.sendRequest('session.attach', { session: sessionID, cols: 80, rows: 24 });
  await actor.sendRequest('session.detach', { session: sessionID });

  const event = await waitFor(() => {
    const found = daemon.events.find((daemonEvent) => daemonEvent.ev === 'SessionDetached');

    invariant(found !== undefined, 'no SessionDetached yet');

    return found;
  });

  expect(event).toMatchObject({ ev: 'SessionDetached', session: { id: sessionID } });
});

test('it broadcasts SessionDetached when an attached client disconnects', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const actor = await daemon.openClient();

  const sessionID = await spawnNamedSession(
    (method, params) => actor.sendRequest(method, params),
    'focus-me',
    daemon.directory,
  );

  await actor.sendRequest('session.attach', { session: sessionID, cols: 80, rows: 24 });

  await waitFor(() => {
    expect(daemon.events).toPartiallyContain({ ev: 'SessionAttached' });
  });

  actor.stop();

  const event = await waitFor(() => {
    const found = daemon.events.find((daemonEvent) => daemonEvent.ev === 'SessionDetached');

    invariant(found !== undefined, 'no SessionDetached yet');

    return found;
  });

  expect(event).toMatchObject({ ev: 'SessionDetached', session: { id: sessionID } });
});

test('it broadcasts no SessionDetached for a detach without an attach', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const actor = await daemon.openClient();

  const sessionID = await spawnNamedSession(
    (method, params) => actor.sendRequest(method, params),
    'focus-me',
    daemon.directory,
  );

  await actor.sendRequest('session.detach', { session: sessionID });
  await actor.sendRequest('session.attach', { session: sessionID, cols: 80, rows: 24 });

  // The attach follows the detach, so its event arriving shows the daemon has already handled the detach.
  await waitFor(() => {
    expect(daemon.events).toPartiallyContain({ ev: 'SessionAttached' });
  });

  expect(daemon.events.filter((daemonEvent) => daemonEvent.ev === 'SessionDetached')).toBeEmpty();
});

test('it runs a configured hook with the same event JSON a watching client receives', async () => {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-',
    options: (paths) => ({
      adapter: buildMockAgentAdapter(),
      hooks: {
        SessionAttached: [
          {
            command: `cat > '${join(paths.directory, 'hook.out')}'; printf '%s\n' "$ATC_EVENT" >> '${join(paths.directory, 'hook.out')}'`,
          },
        ],
      },
    }),
  });

  const actor = await daemon.openClient();

  const sessionID = await spawnNamedSession(
    (method, params) => actor.sendRequest(method, params),
    'focus-me',
    daemon.directory,
  );

  await actor.sendRequest('session.attach', { session: sessionID, cols: 80, rows: 24 });

  const event = await waitFor(() => {
    const found = daemon.events.find((daemonEvent) => daemonEvent.ev === 'SessionAttached');

    invariant(found !== undefined, 'no SessionAttached yet');

    return found;
  });

  const text = await waitFor(() => {
    const written = readFileSync(join(daemon.directory, 'hook.out'), 'utf8');

    invariant(written.endsWith('SessionAttached\n'), 'hook output still incomplete');

    return written;
  });

  const [payload, eventName, rest] = text.split('\n');
  const parsed: unknown = JSON.parse(payload ?? '');

  // The hook reads the wire form, which carries the protocol version the
  // client drops.
  expect({ payload: parsed, eventName, rest }).toStrictEqual({
    payload: { version: 16, ...event },
    eventName: 'SessionAttached',
    rest: '',
  });
});

test('it answers session.get for an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(daemon.client.sendRequest('session.get', { session: 'nope' })).rejects.toMatchObject(
    {
      code: 'no_such_session',
    },
  );
});

test("it reads a spawned session's prompt through session.get", async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    prompt: 'fix the auth bug',
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const record = await daemon.client.sendRequest('session.get', { session: id });

  expect(record).toStrictEqual({
    session: expect.objectContaining({ id }),
    prompt: 'fix the auth bug',
    lastActivityAt: expect.toBeNumber(),
    pending: null,
    result: null,
    sessionRecord: expect.objectContaining({
      format: 'atc.session-record',
      session: id,
      revision: 1,
    }),
    turn: null,
  });
});

test('it answers session.read for an unknown session with no_such_session', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.read', { session: 'nope' }),
  ).rejects.toMatchObject({
    code: 'no_such_session',
  });
});

test('it answers session.read with unsupported for an agent atc cannot read the transcript of', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'worker',
    daemon.directory,
  );

  await expect(daemon.client.sendRequest('session.read', { session: id })).rejects.toMatchObject({
    code: 'unsupported',
  });
});

test('it rejects a session.read cursor the daemon never issued with bad_args', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await expect(
    daemon.client.sendRequest('session.read', { session: 'nope', cursor: 'garbage' }),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it rejects an events cursor passed to session.read with bad_args', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const events = await daemon.client.sendRequest('events.read', {});

  await expect(
    daemon.client.sendRequest('session.read', { session: 'nope', cursor: events['cursor'] }),
  ).rejects.toMatchObject({ code: 'bad_args' });
});

test('it rejects a transcript cursor passed to events.read with bad_args', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const cursor = encodeCursor({ kind: 'transcript', path: join(daemon.directory, 'x'), offset: 0 });

  await expect(daemon.client.sendRequest('events.read', { cursor })).rejects.toMatchObject({
    code: 'bad_args',
  });
});

test('it answers events.read on an empty trail at once with no events and a cursor', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const answer = await daemon.client.sendRequest('events.read', {});

  expect(answer).toStrictEqual({ events: [], cursor: expect.any(String), more: false });
});

test('it holds events.read open while no event arrives within waitMs', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const read = daemon.client.sendRequest('events.read', { waitMs: 600_000 });

  ignoreRejection(read, 'the cleanup closes the client, which fails this read');

  // The ping goes out after the read on the same connection, so its answer
  // shows the daemon has taken the read and is holding it.
  await daemon.client.sendRequest('daemon.ping');

  expect(Bun.peek.status(read)).toBe('pending');
});

test('it answers events.read with no events once waitMs passes without one', async () => {
  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-',
    options: () => ({ adapter: buildMockAgentAdapter(), clock }),
  });

  const read = daemon.client.sendRequest('events.read', { waitMs: 30_000 });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([30_000]);
  });

  clock.advance(30_000);

  const answer = await read;

  expect(answer).toStrictEqual({ events: [], cursor: expect.any(String), more: false });
});

test('it stops only once the quit delay has passed after it answers daemon.quit', async () => {
  const clock = buildStubClock(0);
  const onQuit = mock(() => {});

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-',
    options: () => ({ adapter: buildMockAgentAdapter(), clock, onQuit }),
  });

  const answer = await daemon.client.sendRequest('daemon.quit');

  const pending = clock.collectPending();
  const quitsBeforeDelay = onQuit.mock.calls.length;

  clock.advance(80);

  await waitFor(() => {
    expect(onQuit).toHaveBeenCalledOnce();
  });

  expect(answer).toStrictEqual({});
  expect(pending).toStrictEqual([80]);
  expect(quitsBeforeDelay).toBe(0);
});

test('it broadcasts the restart result it receives as a DaemonRestarted event', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const result = {
    runID: 'run-maple',
    code: 0,
    pid: 4242,
    build: 'atc/0.9.1',
    listenPort: 7400,
    restored: 2,
    total: 2,
    failed: [],
    interrupted: [{ name: 'wren', id: 's-wren' }],
    error: null,
  };

  const answer = await daemon.client.sendRequest('daemon.restarted', { result });

  const event = await waitFor(() => {
    const found = daemon.events.find((daemonEvent) => daemonEvent.ev === 'DaemonRestarted');

    invariant(found !== undefined, 'no DaemonRestarted yet');

    return found;
  });

  expect(answer).toStrictEqual({});
  expect(event).toStrictEqual({ ev: 'DaemonRestarted', result });
});

test('it answers daemon.restarted and broadcasts the unchanged result when the event trail write fails', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const db = new Database(join(daemon.directory, 'state.db'));

  registerTestCleanup(() => {
    db.close();
  });

  db.run('DROP TABLE restart_results');

  const result = buildMockRestartResult({
    runID: 'run-tamarack',
    code: 1,
    restored: 1,
    total: 2,
    failed: [{ name: 'plover', id: 's-plover', reason: 'its agent is not configured' }],
  });

  const answer = await daemon.client.sendRequest('daemon.restarted', { result });

  const event = await waitFor(() => {
    const found = daemon.events.find((daemonEvent) => daemonEvent.ev === 'DaemonRestarted');

    invariant(found !== undefined, 'no DaemonRestarted yet');

    return found;
  });

  expect(answer).toStrictEqual({});
  expect(event).toStrictEqual({ ev: 'DaemonRestarted', result });
  expect(daemon.logs).toContainEqual(expect.stringContaining('restart run run-tamarack'));
});

test('it answers daemon.hello with the same daemon id after a restart', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const first = await openRawDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    first.stop();
  });

  const firstHello = await first.sendHello(daemon.build);

  await daemon.restart();

  const second = await openRawDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    second.stop();
  });

  const secondHello = await second.sendHello(daemon.build);

  expect(secondHello['daemonID']).toBe(firstHello['daemonID']);
});

test('it locates a spawned session on this daemon at the local target', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();
  const probe = await openRawDaemonClient(daemon.socketPath);

  registerTestCleanup(() => {
    probe.stop();
  });

  const hello = await probe.sendHello(daemon.build);

  const ok = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  expect(ok['session']).toMatchObject({
    locator: { daemonID: hello['daemonID'], targetID: 'local' },
  });
});

test('it answers a kill whose fleet write meets a moved ownership epoch with stale_epoch', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  await waitFor(async () => {
    const fleet = await store.loadFleet();

    expect(fleet.map((entry) => String(entry.sessionID))).toContain(String(sessionID));
  });

  seedLaterEpochSessionOwner(
    { dbPath: daemon.dbPath },
    { session_id: String(sessionID), daemon_id: store.daemonID },
  );

  await expect(
    daemon.client.sendRequest('session.kill', { session: sessionID }),
  ).rejects.toMatchObject({
    code: 'stale_epoch',
  });
});

test('it replays the fleet as SessionAdded lines to a subscriber of the events socket', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'two',
    daemon.directory,
  );

  const subscriber = await subscribeToSocketLines(daemon.eventsSocketPath);
  const initial = await subscriber.waitForLine(2);

  expect(initial.map((line) => decodeMessage(line))).toMatchObject([
    {
      kind: 'event',
      message: {
        version: PROTOCOL_V,
        ev: 'SessionAdded',
        session: { name: 'one', cwd: daemon.directory, agent: 'claude', alive: true },
      },
    },
    {
      kind: 'event',
      message: {
        version: PROTOCOL_V,
        ev: 'SessionAdded',
        session: { name: 'two', cwd: daemon.directory, agent: 'claude', alive: true },
      },
    },
  ]);
});

test('it streams a rename to a subscriber of the events socket after the replay', async () => {
  const ctx = setupTest();

  const daemon = await ctx.startDaemon();

  const sessionID = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const subscriber = await subscribeToSocketLines(daemon.eventsSocketPath);

  await subscriber.waitForLine(1);
  await daemon.client.sendRequest('session.update', { session: sessionID, name: 'renamed-one' });

  const streamed = await subscriber.waitForLine(2);

  expect(streamed.map((line) => decodeMessage(line))).toPartiallyContain({
    kind: 'event',
    message: {
      version: PROTOCOL_V,
      ev: 'SessionRenamed',
      sessionID,
      name: 'renamed-one',
      namedBy: 'user',
    },
  });
});

test("it reads the host of a restored headless session on the daemon's clock, and stops reading when it stops", async () => {
  const clock = buildStubClock(0);
  const hostReads: string[] = [];

  const provider = buildStubMemoryProvider({
    kind: 'vm',
    remote: true,
    capabilities: { suspend: true },
    readHostState: (host) => {
      hostReads.push(host);

      return Promise.resolve('asleep');
    },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-',
    options: async (paths) => {
      const store = await openTestStateStore(paths.dbPath);

      const stopStore = registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-vm'),
          cwd: paths.directory,
          mode: 'headless',
          target: 'vm',
          targetIdentity: 'vm:test',
        }),
      ]);

      await stopStore();

      return {
        adapter: buildMockAgentAdapter(),
        clock,
        targets: [buildMockExecutionTarget({ id: 'vm', identity: 'vm:test', provider })],
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });

  await waitFor(() => {
    expect(clock.collectPending()).toContain(15_000);
  });

  clock.advance(15_000);

  await waitFor(async () => {
    const got = await daemon.client.sendRequest('session.get', { session: 's-vm' });

    expect(got).toMatchObject({ session: { lifecycle: { vm: 'asleep', harness: 'exited' } } });
  });

  await daemon.stop();

  clock.advance(15_000);

  expect(hostReads).toStrictEqual(['s-vm']);
});

test('it keeps running and logs the failure when the message bridge of an ended session does not stop', async () => {
  const stub = buildStubMessageBridges();

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: {
        ...buildStubHarnessAdapter({ takesMessages: true }),
        startMessageBridge: stub.startMessageBridge,
      },
    }),
  });

  const id = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  const [bridge] = stub.bridges;

  invariant(bridge !== undefined, 'the spawn starts a message bridge');

  bridge.updateStopsFail(true);

  registerTestCleanup(() => {
    bridge.updateStopsFail(false);
  });

  await daemon.client.sendRequest('session.kill', { session: id });

  await waitFor(() => {
    expect(daemon.logs).toContainEqual(
      expect.stringContaining(`atc bridge-stop event=failed session=${id} error=Error`),
    );
  });

  await expect(daemon.client.sendRequest('daemon.ping')).toResolve();
});

test('it disposes a provider only once the work it owns has ended', async () => {
  const stub = buildStubMessageBridges();
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });
  const steps: string[] = [];

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: {
        ...buildStubHarnessAdapter({ takesMessages: true }),
        startMessageBridge: stub.startMessageBridge,
      },
      targets: [
        buildMockExecutionTarget({
          id: 'local',
          provider: {
            ...provider,
            dispose: () => {
              steps.push('the provider was disposed');
            },
          },
        }),
      ],
    }),
  });

  const killed = await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'one',
    daemon.directory,
  );

  await spawnNamedSession(
    (method, params) => daemon.client.sendRequest(method, params),
    'two',
    daemon.directory,
  );

  const [bridge] = stub.bridges;

  invariant(bridge !== undefined, 'the spawn starts a message bridge');

  bridge.holdStops();

  await daemon.client.sendRequest('session.kill', { session: killed });

  const stopping = daemon.stop();

  // The daemon detaches the running session on its way to the wait.
  await waitFor(() => {
    expect(provider.harnesses.at(-1)?.isDetached()).toBeTrue();
  });

  steps.push('the bridge stopped');
  bridge.finishStops();

  await stopping;

  expect(steps).toStrictEqual(['the bridge stopped', 'the provider was disposed']);
});

test('it keeps running and logs the failure when the sweep cannot remove an expired export', async () => {
  jest.useFakeTimers();

  onTestFinished(() => {
    jest.useRealTimers();
  });

  const clock = buildStubClock(0);

  const daemon = await startTestDaemon({
    options: async (paths) => {
      const store = await openTestStateStore(paths.dbPath);

      const stopStore = registerTestCleanup(() => store.stop());

      await store.writeFleet([
        buildMockFleetEntry({
          sessionID: toSessionID('s-1'),
          cwd: paths.directory,
          mode: 'headless',
          target: 'local',
          targetIdentity: 'local:test',
          logAgentSessionID: toAgentSessionID('agent-1'),
        }),
      ]);

      await stopStore();

      const logs = join(paths.directory, 'home', 'projects', 'p1');

      mkdirSync(logs, { recursive: true });
      writeFileSync(join(logs, 'agent-1.jsonl'), '{"text":"hello"}\n');

      return {
        adapter: buildMockAgentAdapter({
          logFiles: buildTestLogSpec(join(paths.directory, 'home')),
        }),
        clock,
        targets: [
          buildMockExecutionTarget({
            id: 'local',
            identity: 'local:test',
            provider: buildStubLocalProvider(),
          }),
        ],
      };
    },
  });

  await daemon.client.sendRequest('fleet.restore', { cols: 80, rows: 24 });
  await daemon.client.sendRequest('session.export', { session: 's-1' });

  // A folder in place of the export's file is one thing its removal refuses.
  const exportsDirectory = join(daemon.directory, 'exports');
  const [snapshot] = readdirSync(exportsDirectory);

  invariant(snapshot !== undefined, 'the export keeps a snapshot');
  rmSync(join(exportsDirectory, snapshot));
  mkdirSync(join(exportsDirectory, snapshot));

  clock.advance(600_000);
  jest.advanceTimersByTime(60_000);
  jest.useRealTimers();

  await waitFor(() => {
    expect(daemon.logs).toContainEqual(
      expect.stringContaining('atc log-export-sweep event=failed error='),
    );
  });

  await expect(daemon.client.sendRequest('daemon.ping')).toResolve();
});

test("it starts a crashed session again after a restart that follows another session's rename", async () => {
  const harnesses: StubMemoryHarness[] = [];

  const daemon = await startTestDaemon({
    options: () => ({
      restoreFleetOnRestart: true,
      adapter: buildMockAgentAdapter(),
      targets: buildStubTargets([LOCAL_TARGET], {
        spawned: [],
        onStart: (harness) => {
          harnesses.push(harness);
        },
      }),
    }),
  });

  const crashed = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-crashed',
  });

  const other = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-other',
  });

  harnesses[0]?.emitExit({ exitCode: 1 });

  await daemon.client.sendRequest('session.update', {
    session: getRecord(other, 'session')['id'],
    name: 'tide tables',
  });

  await daemon.restart();

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({
      id: getRecord(crashed, 'session')['id'],
      alive: true,
    });
  });
});

test('it leaves a session whose agent quit on its own ended after a restart', async () => {
  const harnesses: StubMemoryHarness[] = [];

  const daemon = await startTestDaemon({
    options: () => ({
      restoreFleetOnRestart: true,
      adapter: buildMockAgentAdapter(),
      targets: buildStubTargets([LOCAL_TARGET], {
        spawned: [],
        onStart: (harness) => {
          harnesses.push(harness);
        },
      }),
    }),
  });

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, resume: 'a-quit' });

  const other = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-other',
  });

  harnesses[0]?.emitExit({ exitCode: 0 });

  await daemon.client.sendRequest('session.update', {
    session: getRecord(other, 'session')['id'],
    name: 'tide tables',
  });

  await daemon.restart();

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({
      sessions: [{ state: 'exited', alive: false }, { alive: true }],
    });
  });
});

test('it starts a session again once its target is back, after a boot without the target saved the fleet', async () => {
  const box = buildMockExecutionTarget({
    id: 'box',
    identity: 'local-pty:box',
    provider: buildStubMemoryProvider({ kind: 'local-pty' }),
  });

  const local = buildMockExecutionTarget({
    id: 'local',
    identity: 'local-pty:test',
    provider: buildStubMemoryProvider({ kind: 'local-pty' }),
  });

  const daemon = await startTestDaemon({
    options: () => ({
      restoreFleetOnRestart: true,
      adapter: buildMockAgentAdapter(),
      targets: [local, box],
    }),
  });

  const stranded = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-stranded',
    target: 'box',
  });

  await daemon.restart(() => ({
    restoreFleetOnRestart: true,
    adapter: buildMockAgentAdapter(),
    targets: [local],
  }));

  await daemon.client.sendRequest('session.spawn', { cwd: daemon.directory, resume: 'a-other' });

  await daemon.restart(() => ({
    restoreFleetOnRestart: true,
    restoreBootTimeoutMs: 10,
    adapter: buildMockAgentAdapter(),
    targets: [local, box],
  }));

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain({
      id: getRecord(stranded, 'session')['id'],
      alive: true,
    });
  });
});

test('it keeps a name a person typed as theirs after a restart', async () => {
  const daemon = await startTestDaemon({
    options: () => ({ restoreFleetOnRestart: true, adapter: buildMockAgentAdapter() }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-1',
  });

  await daemon.client.sendRequest('session.update', {
    session: getRecord(spawned, 'session')['id'],
    name: 'tide tables',
  });

  await daemon.restart();

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toMatchObject({ sessions: [{ name: 'tide tables', namedBy: 'user' }] });
});

test('it keeps a message to one session when another on the same agent session clears', async () => {
  const payload = z.object({ session_id: z.string() });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter({
        takesMessages: true,
        planHookEvents: (hook) => ({
          events: [
            {
              kind: 'heartbeat',
              agentSessionID: toAgentSessionID(payload.parse(hook.payload).session_id),
            },
          ],
        }),
      }),
    }),
  });

  const clearing = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-shared',
  });

  const staying = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    resume: 'a-shared',
  });

  const stayingID = toSessionID(String(getRecord(staying, 'session')['id']));

  const sent = await daemon.client.sendRequest('session.message', {
    session: stayingID,
    text: 'check the build',
  });

  await daemon.sendHookLines({
    atcId: getRecord(clearing, 'session')['id'],
    event: 'SessionStart',
    payload: { session_id: 'a-cleared', source: 'clear' },
  });

  await waitFor(async () => {
    const listed = await daemon.client.sendRequest('session.list');

    expect(listed).toMatchObject({ sessions: [{ agentSessionID: 'a-cleared' }, {}] });
  });

  await daemon.stop();

  const store = await openTestStateStore(daemon.dbPath);

  registerTestCleanup(() => store.stop());

  const held = await store.readMessage(toMessageID(String(sent['message'])), {
    atcID: stayingID,
    agentSessionID: toAgentSessionID('a-shared'),
  });

  invariant(held);

  expect(held.agentSessionID).toBe(toAgentSessionID('a-shared'));
});

test('it refuses to start on the sockets of a running daemon and leaves them reachable', async () => {
  const daemon = await startTestDaemon({
    options: () => ({ adapter: buildMockAgentAdapter() }),
  });

  const other = createTempDir('atc-daemon-other-home-');
  const clock = buildStubClock(0);

  const second = startDaemon({
    adapter: buildMockAgentAdapter(),
    legacyBrokerPlaceholders: [],
    targets: [],
    socketPath: daemon.socketPath,
    reporterSocketPath: daemon.reporterSocketPath,
    eventsSocketPath: daemon.eventsSocketPath,
    stateDir: other.path,
    pidPath: join(daemon.directory, 'daemon.pid'),
    openStore: () => openTestStateStore(join(other.path, 'state.db')),
    statusPath: join(other.path, 'status.json'),
    build: 'atc/test-build',
    clock,
  });

  const refusal = expect(second).rejects.toMatchObject({ code: 'daemon_locked' });

  await waitFor(() => {
    expect(clock.collectPending()).toStrictEqual([50]);
  });

  clock.advance(2000);

  await refusal;

  const client = await daemon.openClient();
  const listed = await client.sendRequest('session.list');

  expect(listed).toStrictEqual({ sessions: [] });
  expect(existsSync(join(daemon.directory, 'daemon.pid'))).toBeFalse();
});
