import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { buildStubHeadlessTurns } from '@atc/daemon/test-utils/build-stub-headless-turns';
import { createLocalPTYProvider } from '@atc/execution-local';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { runWorkspacesPrune } from './run-workspaces-prune';

async function setupTest() {
  const git = await createGitFixture({ prefix: 'atc-workspaces-prune-' });

  const root = createTempDir('atc-workspaces-prune-root-').path;

  const daemon = await startTestDaemon({
    prefix: 'atc-workspaces-prune-daemon-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceRoots: { root, targetRoots: new Map() },
      workspaceCleanup: { enabled: false, check: 'unpushed' },
    }),
  });

  const lines: string[] = [];
  const errors: string[] = [];

  const io = {
    print: (line: string) => {
      lines.push(line);
    },
    printError: (line: string) => {
      errors.push(line);
    },
  };

  const createForgottenSession = async (name: string) => {
    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: join(root, name),
      workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
      cols: 80,
      rows: 24,
    });

    const session = getRecord(spawned, 'session');

    mkdirSync(join(daemon.directory, 'sessions', String(session['id']), 'scratch'), {
      recursive: true,
    });

    await daemon.client.sendRequest('session.kill', { session: session['id'] });
    await daemon.client.sendRequest('session.forget', { session: session['id'] });

    return {
      cwd: String(session['cwd']),
      state: join(daemon.directory, 'sessions', String(session['id'])),
    };
  };

  return { root, daemon, lines, errors, io, createForgottenSession };
}

test('it prints each folder with its verdict on a dry run, and removes nothing', async () => {
  const ctx = await setupTest();
  const clean = await ctx.createForgottenSession('shop-main');
  const dirty = await ctx.createForgottenSession('till-main');

  writeFileSync(join(dirty.cwd, 'receipt.md'), '# Tuesday\n');
  mkdirSync(join(ctx.root, 'by-hand'));

  const code = await runWorkspacesPrune(ctx.daemon.client, { remove: false, io: ctx.io });

  expect({ code, lines: ctx.lines, errors: ctx.errors }).toStrictEqual({
    code: 0,
    lines: [
      expect.stringMatching(/^remove {2}shop-main +\d\S* [KMG]?B {2}clean$/u),
      expect.stringMatching(
        /^keep {4}till-main +\d\S* [KMG]?B {2}1 uncommitted or untracked path$/u,
      ),
      expect.stringMatching(/^skip {4}by-hand +no atc record$/u),
      expect.stringMatching(/^state {3}2 folders +\d\S* [KMG]?B {2}no listed session$/u),
      expect.stringMatching(
        /^run again with --yes to remove 1 workspace and 2 state folders \(\d\S* [KMG]?B\)$/u,
      ),
    ],
    errors: [],
  });

  expect([clean.cwd, dirty.cwd, clean.state, dirty.state]).toSatisfyAll((path: string) =>
    existsSync(path),
  );
});

test('it takes away the clean workspace and the state folders with remove, and keeps the rest', async () => {
  const ctx = await setupTest();
  const clean = await ctx.createForgottenSession('shop-main');
  const dirty = await ctx.createForgottenSession('till-main');

  writeFileSync(join(dirty.cwd, 'receipt.md'), '# Tuesday\n');
  mkdirSync(join(ctx.root, 'by-hand'));

  const code = await runWorkspacesPrune(ctx.daemon.client, { remove: true, io: ctx.io });

  expect({ code, last: ctx.lines.at(-1) }).toStrictEqual({
    code: 0,
    last: expect.stringMatching(/^removed 1 workspace and 2 state folders \(\d\S* [KMG]?B\)$/u),
  });

  expect({
    clean: existsSync(clean.cwd),
    dirty: existsSync(join(dirty.cwd, 'receipt.md')),
    byHand: existsSync(join(ctx.root, 'by-hand')),
    states: [existsSync(clean.state), existsSync(dirty.state)],
  }).toStrictEqual({ clean: false, dirty: true, byHand: true, states: [false, false] });
});

test('it prints the refusal of a principal that is not the owner', async () => {
  const ctx = await setupTest();
  const client = await ctx.daemon.openClient({ principal: 'helper' });
  const code = await runWorkspacesPrune(client, { remove: true, io: ctx.io });

  expect({ code, errors: ctx.errors }).toStrictEqual({
    code: 1,
    errors: [
      "atc workspaces prune: unauthorized: workspaces.prune is open to the daemon's owner only",
    ],
  });
});

test('it answers a forget on a host-destroying target with a token and destroys nothing yet', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const clock = { now: 1_800_000_000_000 };

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      forgetClock: () => clock.now,
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const answer = await daemon.client.sendRequest('session.forget', { session: id });

  expect(answer).toStrictEqual({
    confirmToken: expect.toBeString(),
    expiresAt: 1_800_000_060_000,
  });

  expect(provider.destroyed).toBeEmpty();

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id })],
  });
});

test('it destroys the host and forgets the session when the forget carries its token', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  const forgotten = await daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: true,
    workspace: { outcome: 'none' },
  });

  expect<readonly unknown[]>(provider.destroyed).toStrictEqual([id]);

  await expect(daemon.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });
  await expect(daemon.client.sendRequest('fleet.list')).resolves.toStrictEqual({ fleet: [] });
});

test('it refuses a forget with internal and keeps the session when the host destroy fails', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  provider.setDestroyFailure(new Error('the host did not answer'));

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  const failed = daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  await expect(failed).rejects.toMatchObject({ code: 'internal' });

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id })],
  });
});

test('it refuses a confirm token a forget already took', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  provider.setDestroyFailure(new Error('the host did not answer'));

  const failed = daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  await Promise.allSettled([failed]);

  provider.setDestroyFailure(null);

  const retried = daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  await expect(failed).rejects.toMatchObject({ code: 'internal' });

  await expect(retried).rejects.toMatchObject({
    code: 'confirm_token_invalid',
    data: { reason: 'used' },
  });
});

test('it refuses a confirm token past its lifetime', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const clock = { now: 1_800_000_000_000 };

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      forgetClock: () => clock.now,
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  clock.now += 60_000;

  const late = daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  await expect(late).rejects.toMatchObject({
    code: 'confirm_token_invalid',
    data: { reason: 'expired' },
  });

  expect(provider.destroyed).toBeEmpty();
});

test('it takes a confirm token up to the last millisecond of its lifetime', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const clock = { now: 1_800_000_000_000 };

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      forgetClock: () => clock.now,
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  clock.now += 59_999;

  const forgotten = await daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: true,
    workspace: { outcome: 'none' },
  });
});

test('it refuses a confirm token handed out for another session', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const first = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const second = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const offered = await daemon.client.sendRequest('session.forget', {
    session: getRecord(first, 'session')['id'],
  });

  const crossed = daemon.client.sendRequest('session.forget', {
    session: getRecord(second, 'session')['id'],
    confirmToken: offered['confirmToken'],
  });

  await expect(crossed).rejects.toMatchObject({
    code: 'confirm_token_invalid',
    data: { reason: 'unknown' },
  });
});

test('it forgets a session on the local target at once without a token', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const forgotten = await daemon.client.sendRequest('session.forget', { session: id });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  await expect(daemon.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });
});

test('it refuses a forget of a session the daemon does not hold', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  await expect(
    daemon.client.sendRequest('session.forget', { session: 'no-such-session' }),
  ).rejects.toMatchObject({ code: 'no_such_session' });
});

test('it refuses a forget that refuses a pinned session when a pin lands after the session was read', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });
  await daemon.client.sendRequest('session.get', { session: id });
  await daemon.client.sendRequest('session.update', { session: id, pinned: true });

  const refused = daemon.client.sendRequest('session.forget', {
    session: id,
    refusePinned: true,
    refuseLive: true,
  });

  await expect(refused).rejects.toMatchObject({ code: 'session_pinned', data: { session: id } });

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, pinned: true })],
  });
});

test('it refuses a forget that refuses a pinned session of a sub-session of a pinned session', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = getRecord(spawnedParent, 'session')['id'];

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: parent, pinned: true });

  const refused = daemon.client.sendRequest('session.forget', {
    session: child,
    refusePinned: true,
  });

  await expect(refused).rejects.toMatchObject({ code: 'session_pinned' });

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id: parent }), expect.objectContaining({ id: child })],
  });
});

test('it forgets a sub-session of a pinned session when its parent asks and keeps the parent pinned', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = String(getRecord(spawnedParent, 'session')['id']);

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: parent, pinned: true });
  await daemon.client.sendRequest('session.kill', { session: child, stopOnly: true });

  const fromParent = await daemon.openClient({ session: parent });

  const forgotten = await fromParent.sendRequest('session.forget', {
    session: child,
    refusePinned: true,
    refuseLive: true,
  });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id: parent, pinned: true })],
  });
});

test('it refuses a forget of a sub-session of a pinned session that another session asks for', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = getRecord(spawnedParent, 'session')['id'];

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  const spawnedOther = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const other = String(getRecord(spawnedOther, 'session')['id']);

  await daemon.client.sendRequest('session.update', { session: parent, pinned: true });
  await daemon.client.sendRequest('session.kill', { session: child, stopOnly: true });

  const fromOther = await daemon.openClient({ session: other });

  const refused = fromOther.sendRequest('session.forget', {
    session: child,
    refusePinned: true,
    refuseLive: true,
  });

  await expect(refused).rejects.toMatchObject({ code: 'session_pinned', data: { session: child } });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({ id: child, parent });
});

test('it refuses a forget by its parent of a sub-session pinned on its own', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = String(getRecord(spawnedParent, 'session')['id']);

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: child, pinned: true });
  await daemon.client.sendRequest('session.kill', { session: child, stopOnly: true });

  const fromParent = await daemon.openClient({ session: parent });

  const refused = fromParent.sendRequest('session.forget', {
    session: child,
    refusePinned: true,
    refuseLive: true,
  });

  await expect(refused).rejects.toMatchObject({ code: 'session_pinned', data: { session: child } });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed['sessions']).toPartiallyContain({ id: child, pinned: true });
});

test('it keeps a dead sub-session pinned on its own as a top-level session when its parent is forgotten', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = getRecord(spawnedParent, 'session')['id'];

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: child, pinned: true });
  await daemon.client.sendRequest('session.kill', { session: parent, stopOnly: true });

  await daemon.client.sendRequest('session.forget', {
    session: parent,
    refusePinned: true,
    refuseLive: true,
  });

  const listed = await daemon.client.sendRequest('session.list');

  expect(listed).toStrictEqual({
    sessions: [expect.objectContaining({ id: child, pinned: true })],
  });

  expect(listed['sessions']).not.toPartiallyContain({ parent });
});

test('it stops a sub-session of a pinned session when its parent asks', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = String(getRecord(spawnedParent, 'session')['id']);

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: parent, pinned: true });

  const fromParent = await daemon.openClient({ session: parent });
  const stopped = await fromParent.sendRequest('session.kill', { session: child, stopOnly: true });

  expect(stopped).toStrictEqual({ stopped: true });
});

test('it forgets a detached sub-session of a pinned session and keeps the former parent pinned', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = getRecord(spawnedParent, 'session')['id'];

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: parent, pinned: true });
  await daemon.client.sendRequest('session.kill', { session: child, stopOnly: true });
  await daemon.client.sendRequest('session.update', { session: child, parent: null });

  const forgotten = await daemon.client.sendRequest('session.forget', {
    session: child,
    refusePinned: true,
    refuseLive: true,
  });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id: parent, pinned: true })],
  });
});

test('it refuses an update whose parent is not null and leaves the sub-session under its parent', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawnedParent = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const parent = getRecord(spawnedParent, 'session')['id'];

  const spawnedChild = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    parent,
  });

  const child = getRecord(spawnedChild, 'session')['id'];
  const refused = daemon.client.sendRequest('session.update', { session: child, parent });

  await expect(refused).rejects.toMatchObject({ code: 'bad_args' });

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [
      expect.objectContaining({ id: parent }),
      expect.objectContaining({ id: child, parent }),
    ],
  });
});

test('it refuses a forget that refuses a live session when the session is live', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  const refused = daemon.client.sendRequest('session.forget', {
    session: id,
    refusePinned: true,
    refuseLive: true,
  });

  await expect(refused).rejects.toMatchObject({ code: 'session_live', data: { session: id } });

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id, alive: true })],
  });
});

test('it forgets a dead unpinned session when the forget refuses pinned and live sessions', async () => {
  const provider = createLocalPTYProvider();

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const forgotten = await daemon.client.sendRequest('session.forget', {
    session: id,
    refusePinned: true,
    refuseLive: true,
  });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  await expect(daemon.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });
});

test('it refuses a pinned session on a host-destroying target before it hands out a token', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.update', { session: id, pinned: true });

  const refused = daemon.client.sendRequest('session.forget', { session: id, refusePinned: true });

  await expect(refused).rejects.toMatchObject({ code: 'session_pinned' });
});

test('it keeps a headless run going when the forget of its session fails to destroy the host', async () => {
  const headless = buildStubHeadlessTurns();

  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
    startProcess: headless.startProcess,
  });

  provider.setDestroyFailure(new Error('the remote host is unreachable'));

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter({
        headless: headless.headless,

        planHookEvents: () => ({ events: [{ kind: 'ended' }] }),
      }),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
    resume: 'agent-1',
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  await daemon.client.sendRequest('session.eject', { session: id });
  await daemon.sendHookLines({ atcId: id, event: 'SessionEnd', payload: {} });

  await waitFor(() => {
    expect(headless.turns).toHaveLength(1);
  });

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  const forgotten = daemon.client.sendRequest('session.forget', {
    session: id,
    confirmToken: offered['confirmToken'],
  });

  await expect(forgotten).rejects.toMatchObject({ code: 'internal' });

  expect<readonly unknown[]>(
    headless.turns.map((turn) => ({ request: turn.request, killed: turn.isKilled() })),
  ).toStrictEqual([
    {
      request: {
        cwd: daemon.directory,
        directory: join(daemon.directory, 'sessions', id),
        prompt:
          'Continue the task autonomously. Verify your work as you go and stop when it is complete.',
        resume: 'agent-1',
      },
      killed: false,
    },
  ]);

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [{ id, mode: 'headless' }],
  });
});

test('it refuses a principal forget without a token of a session on a target it may not use as a session that does not exist, destroying nothing', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      principals: new Map([['outsider', []]]),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });

  const refused = daemon.client.sendRequest('session.forget', { session: id }, 'outsider');

  await expect(refused).rejects.toMatchObject({
    name: 'AtcError',
    code: 'no_such_session',
    message: `no session '${id}'`,
    data: {},
  });

  expect(provider.destroyed).toBeEmpty();

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id })],
  });
});

test('it refuses a principal forget without a token of a session that does not exist', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      principals: new Map([['outsider', []]]),
    }),
  });

  const refused = daemon.client.sendRequest(
    'session.forget',
    { session: 'no-such-session' },
    'outsider',
  );

  await expect(refused).rejects.toMatchObject({
    name: 'AtcError',
    code: 'no_such_session',
    message: "no session 'no-such-session'",
    data: {},
  });
});

test('it refuses a principal forget with the owner token of a session on a target it may not use as a session that does not exist, destroying nothing', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      principals: new Map([['outsider', []]]),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await daemon.client.sendRequest('session.kill', { session: id });

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  const refused = daemon.client.sendRequest(
    'session.forget',
    { session: id, confirmToken: offered['confirmToken'] },
    'outsider',
  );

  await expect(refused).rejects.toMatchObject({
    name: 'AtcError',
    code: 'no_such_session',
    message: `no session '${id}'`,
    data: {},
  });

  expect(provider.destroyed).toBeEmpty();

  await expect(daemon.client.sendRequest('session.list')).resolves.toMatchObject({
    sessions: [expect.objectContaining({ id })],
  });
});

test('it refuses a principal forget with the owner token of a session that does not exist', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      principals: new Map([['outsider', []]]),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const offered = await daemon.client.sendRequest('session.forget', { session: id });

  const refused = daemon.client.sendRequest(
    'session.forget',
    { session: 'no-such-session', confirmToken: offered['confirmToken'] },
    'outsider',
  );

  await expect(refused).rejects.toMatchObject({
    name: 'AtcError',
    code: 'no_such_session',
    message: "no session 'no-such-session'",
    data: {},
  });
});

test('it destroys the host when a principal that may use its target forgets with the token', async () => {
  const provider = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-forget-',
    options: () => ({
      adapter: buildMockAgentAdapter(),
      targets: [
        { id: 'local', kind: provider.kind, options: {}, identity: 'test:local', provider },
      ],
      principals: new Map([['insider', ['local']]]),
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await daemon.client.sendRequest('session.kill', { session: id });

  const offered = await daemon.client.sendRequest('session.forget', { session: id }, 'insider');

  const forgotten = await daemon.client.sendRequest(
    'session.forget',
    { session: id, confirmToken: offered['confirmToken'] },
    'insider',
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: true,
    workspace: { outcome: 'none' },
  });

  expect<readonly unknown[]>(provider.destroyed).toStrictEqual([id]);

  await expect(daemon.client.sendRequest('session.list')).resolves.toStrictEqual({ sessions: [] });
});

// A git command a test runs in a workspace the daemon clones passes an identity, since the clone holds none under the test home.

test('it removes a workspace whose work is pushed, and the state folder, and reports removed', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const cwd = String(session['cwd']);
  const stateFolder = join(daemon.directory, 'sessions', String(session['id']), 'scratch');

  mkdirSync(stateFolder, { recursive: true });

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'removed', path: cwd, found: [] },
  });

  expect(existsSync(cwd)).toBeFalse();
  expect(existsSync(stateFolder)).toBeFalse();
});

test('it keeps a workspace with an uncommitted change, removes the state folder, and reports why', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const cwd = String(session['cwd']);
  const stateFolder = join(daemon.directory, 'sessions', String(session['id']));

  mkdirSync(stateFolder, { recursive: true });
  writeFileSync(join(cwd, 'plan.md'), '# next steps\n');

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: cwd, reasons: ['1 uncommitted or untracked path'] },
  });

  expect(existsSync(join(cwd, 'plan.md'))).toBeTrue();
  expect(existsSync(stateFolder)).toBeFalse();
});

test('it waits for a killed session that exits late, and keeps what it wrote on the way out', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

  const trapped = join(git.directory, 'trap-ready');

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter({
        planSpawn: () => ({
          bin: 'sh',
          args: [
            '-c',
            `trap 'sleep 0.5; echo "- ship the cart fix" > late-notes.md; exit 0' HUP TERM; : > '${trapped}'; while :; do sleep 0.1; done`,
          ],
        }),
      }),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const cwd = String(session['cwd']);

  await waitFor(() => {
    expect(existsSync(trapped)).toBeTrue();
  });

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: cwd, reasons: ['1 uncommitted or untracked path'] },
  });

  expect(existsSync(join(cwd, 'late-notes.md'))).toBeTrue();
});

test('it keeps a workspace with a stash and reports it', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const cwd = String(session['cwd']);

  writeFileSync(join(cwd, 'README.md'), 'hello, set aside\n');

  await $`git -c user.name=tester -c user.email=tester@example.com stash --quiet`
    .env(git.env)
    .cwd(cwd)
    .quiet();

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: cwd, reasons: ['1 stash'] },
  });

  expect(existsSync(cwd)).toBeTrue();
});

test('it keeps a workspace with unpushed commits on a branch and reports them', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const cwd = String(session['cwd']);

  await $`git switch --quiet -c fix-cart`.env(git.env).cwd(cwd).quiet();

  await $`git -c user.name=tester -c user.email=tester@example.com commit --quiet --allow-empty -m ${'fix the cart total'}`
    .env(git.env)
    .cwd(cwd)
    .quiet();

  await $`git -c user.name=tester -c user.email=tester@example.com commit --quiet --allow-empty -m ${'cover the cart total'}`
    .env(git.env)
    .cwd(cwd)
    .quiet();

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: cwd, reasons: ['2 unpushed commits on fix-cart'] },
  });

  expect(existsSync(cwd)).toBeTrue();
});

test('it keeps a workspace with a commit made on a detached HEAD and reports it', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const cwd = String(session['cwd']);

  await $`git switch --quiet --detach`.env(git.env).cwd(cwd).quiet();

  await $`git -c user.name=tester -c user.email=tester@example.com commit --quiet --allow-empty -m ${'try a lighter query'}`
    .env(git.env)
    .cwd(cwd)
    .quiet();

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'kept', path: cwd, reasons: ['1 unpushed commit on a detached HEAD'] },
  });

  expect(existsSync(cwd)).toBeTrue();
});

test('it keeps the workspace and the state folder when cleanup is off', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: false, check: 'unpushed' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const stateFolder = join(daemon.directory, 'sessions', String(session['id']));

  mkdirSync(stateFolder, { recursive: true });

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(existsSync(String(session['cwd']))).toBeTrue();
  expect(existsSync(stateFolder)).toBeTrue();
});

test('it removes a workspace with an unpushed commit under the none check, and lists the commit', async () => {
  const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
          provider: createLocalPTYProvider(),
        },
      ],
      workspaceCleanup: { enabled: true, check: 'none' },
    }),
  });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: join(git.directory, 'shop-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');
  const cwd = String(session['cwd']);

  await $`git -c user.name=tester -c user.email=tester@example.com commit --quiet --allow-empty -m ${'draft the cart total'}`
    .env(git.env)
    .cwd(cwd)
    .quiet();

  await daemon.client.sendRequest('session.kill', { session: session['id'] });

  const forgotten = await daemon.client.sendRequest('session.forget', { session: session['id'] });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'removed', path: cwd, found: ['1 unpushed commit on main'] },
  });

  expect(existsSync(cwd)).toBeFalse();
});

test.each([['unpushed' as const], ['none' as const]])(
  'it keeps a folder atc did not create under the %s check',
  async (check) => {
    const temporaryDirectory = createTempDir('atc-forget-plain-');

    const daemon = await startTestDaemon({
      options: () => ({
        adapter: buildMockAgentAdapter(),
        targets: [
          {
            id: 'local',
            kind: 'local-pty',
            options: {},
            identity: 'local:test',
            provider: createLocalPTYProvider(),
          },
        ],
        workspaceCleanup: { enabled: true, check },
      }),
    });

    const folder = join(temporaryDirectory.path, 'hand-made');

    mkdirSync(folder);
    writeFileSync(join(folder, 'notes.md'), '# mine\n');

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: folder,
      cols: 80,
      rows: 24,
    });

    const id = getRecord(spawned, 'session')['id'];

    await daemon.client.sendRequest('session.kill', { session: id });

    const forgotten = await daemon.client.sendRequest('session.forget', { session: id });

    expect(forgotten).toStrictEqual({
      forgotten: true,
      destroyed: false,
      workspace: { outcome: 'none' },
    });

    expect(existsSync(join(folder, 'notes.md'))).toBeTrue();
  },
);

test.each([['unpushed' as const], ['none' as const]])(
  'it keeps a workspace another listed session runs in under the %s check',
  async (check) => {
    const git = await createGitFixture({ prefix: 'atc-forget-workspace-' });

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
            provider: createLocalPTYProvider(),
          },
        ],
        workspaceCleanup: { enabled: true, check },
      }),
    });

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: join(git.directory, 'shop-main'),
      workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
      cols: 80,
      rows: 24,
    });

    const session = getRecord(spawned, 'session');
    const cwd = String(session['cwd']);

    const neighbour = await daemon.client.sendRequest('session.spawn', { cwd, cols: 80, rows: 24 });

    const neighbourID = String(getRecord(neighbour, 'session')['id']);

    await daemon.client.sendRequest('session.kill', { session: session['id'] });

    const forgotten = await daemon.client.sendRequest('session.forget', {
      session: session['id'],
    });

    expect(forgotten).toStrictEqual({
      forgotten: true,
      destroyed: false,
      workspace: { outcome: 'kept', path: cwd, reasons: [`in use by session ${neighbourID}`] },
    });

    expect(existsSync(cwd)).toBeTrue();
  },
);
