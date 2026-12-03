import { expect, onTestFinished, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { startTestDaemon } from '@atc/daemon/test-utils/start-test-daemon';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createSessionActionsHarness } from '../test-utils/create-session-actions-harness';

test('#sendEnd shows the kept folder and its reasons when the forget keeps the workspace', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const git = await createGitFixture({ prefix: 'atc-tui-forget-' });

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: join(git.directory, 'orchard-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');

  writeFileSync(join(String(session['cwd']), 'harvest-plan.md'), '# pick the pears first\n');

  await ctx.client.sendRequest('session.kill', { session: session['id'] });
  await ctx.actions.sendEnd({ daemon: null, id: String(session['id']) }, false);

  expect(ctx.overlay.notice).toBe('kept orchard-main: 1 uncommitted or untracked path');
});

test("#sendEnd ends a sub-session on its parent's machine at once, asking no machine question", async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };
  const base = { target: 'remote-vm', cwd: ctx.directory, cols: 80, rows: 24 };

  const parent = await ctx.client.sendRequest('session.spawn', base);

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await ctx.client.sendRequest('session.spawn', { ...base, parent: parentID });

  const childID = String(getRecord(child, 'session')['id']);

  await ctx.actions.sendEnd({ daemon: null, id: childID }, false);

  const listed = await ctx.client.sendRequest('session.list');

  expect({
    confirm: ctx.service.getSnapshot().value.confirm,
    destroyed: ctx.remote.destroyed,
    left: getRecords(listed, 'sessions').map((session) => session['id']),
  }).toStrictEqual({ confirm: 'none', destroyed: [], left: [parentID] });
});

test('#sendEnd ends a sub-session of a pinned parent, and keeps the parent', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };
  const base = { target: 'local', cwd: ctx.directory, cols: 80, rows: 24 };

  const parent = await ctx.client.sendRequest('session.spawn', base);

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await ctx.client.sendRequest('session.spawn', { ...base, parent: parentID });

  const childID = String(getRecord(child, 'session')['id']);

  await ctx.client.sendRequest('session.update', { session: parentID, pinned: true });
  await ctx.actions.sendEnd({ daemon: null, id: childID }, false);

  const listed = await ctx.client.sendRequest('session.list');

  expect({
    notice: ctx.overlay.notice,
    left: getRecords(listed, 'sessions').map((session) => session['id']),
  }).toStrictEqual({ notice: null, left: [parentID] });
});

test('#sendKill keeps a session in the fleet when it exited before the kill arrived', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id, stopOnly: true });
  await ctx.actions.sendKill({ daemon: null, id });

  const listed = await ctx.client.sendRequest('session.list');

  expect(getRecords(listed, 'sessions').map((session) => session['id'])).toStrictEqual([id]);
});

test('#sendEnd shows no notice when the forget removes the workspace', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const git = await createGitFixture({ prefix: 'atc-tui-forget-' });

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: join(git.directory, 'orchard-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id: String(id) }, false);

  expect(ctx.overlay.notice).toBeNull();
});

test('#sendEnd stops a live session and removes it from the fleet', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.actions.sendEnd({ daemon: null, id }, false);

  expect({
    notice: ctx.overlay.notice,
    listed: await ctx.client.sendRequest('session.list'),
  }).toStrictEqual({ notice: null, listed: { sessions: [] } });
});

test('#sendEnd ends a pinned session', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.update', { session: id, pinned: true });
  await ctx.actions.sendEnd({ daemon: null, id }, false);

  expect({
    notice: ctx.overlay.notice,
    listed: await ctx.client.sendRequest('session.list'),
  }).toStrictEqual({ notice: null, listed: { sessions: [] } });
});

test('#sendEnd asks once more when the forget destroys the host, and destroys nothing yet', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'remote-vm',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id }, false);

  expect({
    confirmKey: ctx.service.getSnapshot().context.confirmKey,
    destroyed: ctx.remote.destroyed,
  }).toStrictEqual({ confirmKey: { daemon: null, id }, destroyed: [] });
});

test('#sendEnd hands the offered token back and forgets the session with its host', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'remote-vm',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id }, true);

  expect({
    notice: ctx.overlay.notice,
    listed: await ctx.client.sendRequest('session.list'),
  }).toStrictEqual({ notice: null, listed: { sessions: [] } });
});

test("#sendEnd shows the daemon's refusal when the host destroy fails", async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createStubExecutionProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  ctx.remote.setDestroyFailure(new Error('the orchard host did not answer'));

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'remote-vm',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id }, true);

  expect(ctx.overlay.notice).toInclude('the orchard host did not answer');
});
