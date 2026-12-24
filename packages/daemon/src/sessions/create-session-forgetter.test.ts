import { expect, mock, test } from 'bun:test';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { buildMockTurnUsage } from '@atc/plugin-api/test-utils/build-mock-turn-usage';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessTurns } from '../test-utils/build-stub-headless-turns';
import { buildStubHostHold } from '../test-utils/build-stub-host-hold';
import { buildStubLocalProvider } from '../test-utils/build-stub-local-provider';
import { buildStubLog } from '../test-utils/build-stub-log';
import { createConfirmTokens } from './create-confirm-tokens';
import { createForgetCleanup } from './create-forget-cleanup';
import { REMOVE_DIR_SCRIPT } from './create-host-dir-claims';
import { createSessionForgetter } from './create-session-forgetter';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime, hasActiveTurn } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { WORKSPACE_CHECK_SCRIPT } from './run-workspace-check';
import { startHeadlessTurn } from './start-headless-turn';

interface SetupTestConfig {
  readonly destroy: boolean;

  readonly suspend?: boolean;

  readonly cleanupEnabled?: boolean;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-session-forgetter-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const clock = buildStubClock(1_000_000);

  const runtimes = new Map<SessionID, SessionRuntime>();

  const headless = buildStubHeadlessTurns();

  const provider = buildStubLocalProvider({
    capabilities: { suspend: config.suspend ?? config.destroy, destroy: config.destroy },
    startProcess: headless.startProcess,
  });

  const stopMessageBridge = mock<(id: SessionID) => Promise<void>>(() => Promise.resolve());
  const fleetWrites = buildStubHostHold();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    hasActiveTurn: (id) => hasActiveTurn(runtimes.get(id)),
    fallback: null,
    store: {
      ...store,
      writeFleet: async (entries, removed) => {
        await fleetWrites.waitForRelease();
        await store.writeFleet(entries, removed);
      },
    },
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [{ ...buildStubHarnessAdapter(), headless: headless.headless }],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    events: {
      stopMessageBridge,
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const log = buildStubLog();

  manager.log = log.log;

  const stateDir = join(temporaryDirectory.path, 'state');

  const forgetter = createSessionForgetter({
    manager,
    findRuntime: (id) => runtimes.get(id),
    tokens: createConfirmTokens({ now: () => clock.now(), lifetimeMs: 60_000 }),
    cleanup: createForgetCleanup({
      manager,
      store,
      stateDir,
      removeDir: (directory) => rm(directory, { recursive: true, force: true }),
      settings: { enabled: config.cleanupEnabled !== false, check: 'unpushed' },
    }),
  });

  return {
    directory: temporaryDirectory.path,
    stateDir,
    store,
    log,
    provider,
    manager,
    runtimes,
    stopMessageBridge,
    headless,
    fleetWrites,
    forgetter,
  };
}

test('it forgets a session at once on a target that cannot destroy its host', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.forgetter.killSession(session.id, false);

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(ctx.manager.sessions).toBeEmpty();
});

test('it answers a forget on a host-destroying target with a token and destroys nothing', async () => {
  const ctx = await setupTest({ destroy: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.forgetter.killSession(session.id, false);

  const answer = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(answer).toMatchObject({ expiresAt: 1_060_000 });
  expect(ctx.provider.destroyed).toBeEmpty();
  expect(ctx.manager.sessions).toHaveLength(1);
});

test('it destroys the host and forgets the session when the forget carries its token', async () => {
  const ctx = await setupTest({ destroy: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.forgetter.killSession(session.id, false);

  const answer = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  invariant(typeof answer === 'object' && 'confirmToken' in answer);

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    answer.confirmToken,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: true,
    workspace: { outcome: 'none' },
  });

  expect(ctx.provider.destroyed).toHaveLength(1);
});

test("it forgets a sub-session on its parent's host at once, with no token, on a host-destroying target", async () => {
  const ctx = await setupTest({ destroy: true });

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: parent.id,
  });

  await ctx.forgetter.killSession(child.id, false);

  const forgotten = await ctx.forgetter.forgetSession(
    child.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(ctx.manager.sessions.map((session) => session.id)).toStrictEqual([parent.id]);
  expect(ctx.provider.destroyed).toBeEmpty();
});

test('it refuses a pinned session when the caller asks it to', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.pinned = true;

  const forgotten = ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: true, live: false },
    null,
  );

  await expect(forgotten).rejects.toThrowWithMessage(AtcError, /is pinned/u);
});

test('it forgets a sub-session of a pinned session when its parent asks', async () => {
  const ctx = await setupTest({ destroy: false });

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: parent.id,
  });

  parent.pinned = true;

  await ctx.forgetter.killSession(child.id, false);

  const forgotten = await ctx.forgetter.forgetSession(
    child.id,
    undefined,
    { pinned: true, live: false },
    parent.id,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });
});

test('it forgets a session that a sub-session of a pinned session spawned when that sub-session asks', async () => {
  const ctx = await setupTest({ destroy: false });

  const lead = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const reviewer = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'reviewer',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: lead.id,
  });

  const helper = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: reviewer.id,
  });

  lead.pinned = true;

  await ctx.forgetter.killSession(helper.id, true);

  const forgotten = await ctx.forgetter.forgetSession(
    helper.id,
    undefined,
    { pinned: true, live: true },
    reviewer.id,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });
});

test('it refuses a sub-session of a pinned session that its sibling asks to forget', async () => {
  const ctx = await setupTest({ destroy: false });

  const lead = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const reviewer = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'reviewer',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: lead.id,
  });

  const helper = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: lead.id,
  });

  lead.pinned = true;

  const forgotten = ctx.forgetter.forgetSession(
    helper.id,
    undefined,
    { pinned: true, live: false },
    reviewer.id,
  );

  await expect(forgotten).rejects.toMatchObject({ code: 'session_pinned' });
});

test('it refuses a session pinned on its own when the sub-session that spawned it asks', async () => {
  const ctx = await setupTest({ destroy: false });

  const lead = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const reviewer = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'reviewer',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: lead.id,
  });

  const helper = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: reviewer.id,
  });

  helper.pinned = true;
  lead.pinned = true;

  const forgotten = ctx.forgetter.forgetSession(
    helper.id,
    undefined,
    { pinned: true, live: false },
    reviewer.id,
  );

  await expect(forgotten).rejects.toMatchObject({ code: 'session_pinned' });
});

test('it forgets a session spawned through another sub-session when the first in the chain asks', async () => {
  const ctx = await setupTest({ destroy: false });

  const lead = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const reviewer = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'reviewer',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: lead.id,
  });

  const helper = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: reviewer.id,
  });

  const runner = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'runner',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: lead.id,
    spawner: helper.id,
  });

  lead.pinned = true;

  await ctx.forgetter.killSession(runner.id, true);

  const forgotten = await ctx.forgetter.forgetSession(
    runner.id,
    undefined,
    { pinned: true, live: true },
    reviewer.id,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });
});

test('it refuses a sub-session of a pinned session that another caller asks to forget', async () => {
  const ctx = await setupTest({ destroy: false });

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: parent.id,
  });

  parent.pinned = true;

  const forgotten = ctx.forgetter.forgetSession(
    child.id,
    undefined,
    { pinned: true, live: false },
    null,
  );

  await expect(forgotten).rejects.toThrowWithMessage(AtcError, /is pinned/u);
});

test('it refuses a live session when the caller asks it to', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const forgotten = ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: true },
    null,
  );

  await expect(forgotten).rejects.toThrowWithMessage(AtcError, /is live/u);
});

test('it answers a forget of a session the manager does not hold as missing', async () => {
  const ctx = await setupTest({ destroy: false });

  const forgotten = await ctx.forgetter.forgetSession(
    toSessionID('s-gone'),
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toBe('missing');
});

test('it stops a live session that a kill asks to stop', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const outcome = await ctx.forgetter.killSession(session.id, true);

  expect(outcome).toBe('stopped');
  expect(session.pty).toBeNull();
});

test('it answers a kill of a session the manager does not hold as missing', async () => {
  const ctx = await setupTest({ destroy: false });

  await expect(ctx.forgetter.killSession(toSessionID('s-gone'), false)).resolves.toBe('missing');
});

test('it stops the headless run of a session a kill ends', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  const stop = mock(() => Promise.resolve());

  runtime.headlessRun = { stop, abandon: () => {} };

  await ctx.forgetter.killSession(session.id, true);

  expect(stop).toHaveBeenCalledOnce();
});

test('it removes the state folder of a session it forgets', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const folder = join(ctx.stateDir, 'sessions', session.id);

  mkdirSync(join(folder, 'scratch'), { recursive: true });
  writeFileSync(join(folder, 'scratch', 'draft.md'), '# plan\n');

  await ctx.forgetter.killSession(session.id, false);
  await ctx.forgetter.forgetSession(session.id, undefined, { pinned: false, live: false }, null);

  expect(existsSync(folder)).toBeFalse();
});

test('it keeps the state folder of a forgotten session when cleanup is off', async () => {
  const ctx = await setupTest({ destroy: false, cleanupEnabled: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const folder = join(ctx.stateDir, 'sessions', session.id);

  mkdirSync(join(folder, 'scratch'), { recursive: true });

  await ctx.forgetter.killSession(session.id, false);

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(existsSync(join(folder, 'scratch'))).toBeTrue();
});

test('it removes the state folder of an exited session that a second kill forgets', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const folder = join(ctx.stateDir, 'sessions', session.id);

  mkdirSync(join(folder, 'codex'), { recursive: true });

  await ctx.forgetter.killSession(session.id, false);

  const outcome = await ctx.forgetter.killSession(session.id, false);

  expect(outcome).toBe('removed');
  expect(existsSync(folder)).toBeFalse();
});

test('it removes the state folder of each sub-session the forget takes with it', async () => {
  const ctx = await setupTest({ destroy: false });

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: parent.id,
  });

  const folder = join(ctx.stateDir, 'sessions', child.id);

  mkdirSync(join(folder, 'scratch'), { recursive: true });

  await ctx.forgetter.killSession(parent.id, false);
  await ctx.forgetter.forgetSession(parent.id, undefined, { pinned: false, live: false }, null);

  expect(ctx.manager.sessions).toBeEmpty();
  expect(existsSync(folder)).toBeFalse();
});

test('it keeps the state folder of a pinned sub-session that the forget leaves listed', async () => {
  const ctx = await setupTest({ destroy: false });

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const child = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: parent.id,
  });

  child.pinned = true;

  const folder = join(ctx.stateDir, 'sessions', child.id);

  mkdirSync(join(folder, 'scratch'), { recursive: true });

  await ctx.forgetter.killSession(parent.id, false);
  await ctx.forgetter.forgetSession(parent.id, undefined, { pinned: false, live: false }, null);

  expect(ctx.manager.sessions.map((session) => session.id)).toStrictEqual([child.id]);
  expect(existsSync(join(folder, 'scratch'))).toBeTrue();
});

test('it logs a state folder it cannot remove and still forgets the session', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  mkdirSync(ctx.stateDir, { recursive: true });
  writeFileSync(join(ctx.stateDir, 'sessions'), 'not a folder');

  await ctx.forgetter.killSession(session.id, false);

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(ctx.log.lines).toContain(
    `atc: left ${join(ctx.stateDir, 'sessions', session.id)} after session ${session.id} was forgotten, since removing it failed: ENOTDIR: not a directory, rm '${join(ctx.stateDir, 'sessions', session.id)}'`,
  );
});

test('it reports no workspace and runs no check when the forget destroys the host', async () => {
  const ctx = await setupTest({ destroy: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: ctx.directory,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    {
      phase: 'ready',
      repoURL: 'https://example.com/shop.git',
      sha: 'c0ffee0c0ffee0c0ffee0c0ffee0c0ffee0c0ffe',
      materializedAt: 2000,
    },
    2000,
  );

  await ctx.forgetter.killSession(session.id, false);

  const answer = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  invariant(typeof answer === 'object' && 'confirmToken' in answer);

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    answer.confirmToken,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: true,
    workspace: { outcome: 'none' },
  });

  expect(
    ctx.provider.commands.filter((spec) => spec.argv.includes(WORKSPACE_CHECK_SCRIPT)),
  ).toBeEmpty();

  expect(existsSync(ctx.directory)).toBeTrue();
});

test("it checks and removes the workspace of a sub-session on its parent's host through the provider", async () => {
  const ctx = await setupTest({ destroy: false, suspend: true });
  const git = await createGitFixture({ prefix: 'atc-forget-shared-host-' });

  const parent = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'lead',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const child = await ctx.manager.spawn({
    cwd: git.work,
    name: 'helper',
    prompt: '',
    cols: 80,
    rows: 24,
    parent: parent.id,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: child.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    child.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const path = realpathSync(git.work);

  await ctx.forgetter.killSession(child.id, false);

  const forgotten = await ctx.forgetter.forgetSession(
    child.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'removed', path, found: [] },
  });

  expect(
    ctx.provider.commands
      .filter(
        (spec) =>
          spec.argv.includes(WORKSPACE_CHECK_SCRIPT) || spec.argv.includes(REMOVE_DIR_SCRIPT),
      )
      .map((spec) => ({
        step: spec.argv.includes(REMOVE_DIR_SCRIPT) ? 'removal' : 'check',
        host: spec.host,
      })),
  ).toStrictEqual([
    { step: 'check', host: parent.id },
    { step: 'removal', host: parent.id },
  ]);

  expect(existsSync(git.work)).toBeFalse();
});

test('it keeps the workspace of a session whose killed process atc never sees exit, even after a forced kill', async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-unended-' });

  const session = await ctx.manager.spawn({
    cwd: git.work,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const [harness] = ctx.provider.harnesses;

  invariant(harness !== undefined);

  harness.detach();

  ctx.manager.failedSpawnExitWaitMs = 1;

  await ctx.forgetter.killSession(session.id, false);

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: {
      outcome: 'kept',
      path: git.work,
      reasons: ["unchecked: atc could not confirm that the session's process exited"],
    },
  });

  expect(existsSync(git.work)).toBeTrue();
});

test('it keeps the workspace of a session whose headless turn ran when the forget began', async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-headless-' });

  const session = await ctx.manager.spawn({
    cwd: git.work,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const started = startHeadlessTurn({
    manager: ctx.manager,
    findRuntime: (id) => ctx.runtimes.get(id),
    sessionID: session.id,
    number: 1,
    prompt: 'tidy the notes',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {},
  });

  invariant(started, 'the headless turn did not start');

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: {
      outcome: 'kept',
      path: git.work,
      reasons: ["unchecked: atc could not confirm that the session's process exited"],
    },
  });

  expect(existsSync(git.work)).toBeTrue();
});

test('it keeps the workspace of a session whose headless turn a stop aborted before the forget', async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-headless-' });

  const session = await ctx.manager.spawn({
    cwd: git.work,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime !== undefined);

  const started = startHeadlessTurn({
    manager: ctx.manager,
    findRuntime: (id) => ctx.runtimes.get(id),
    sessionID: session.id,
    number: 1,
    prompt: 'tidy the notes',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {},
  });

  invariant(started, 'the headless turn did not start');

  ignoreRejection(
    runtime.stopHeadlessRun('end'),
    'the stop only resolves, and the forget below needs it under way',
  );

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: {
      outcome: 'kept',
      path: git.work,
      reasons: ["unchecked: atc could not confirm that the session's process exited"],
    },
  });

  expect(existsSync(git.work)).toBeTrue();
});

test('it keeps the workspace of a session whose headless turn reported its result before the forget', async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-headless-' });

  const session = await ctx.manager.spawn({
    cwd: git.work,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const started = startHeadlessTurn({
    manager: ctx.manager,
    findRuntime: (id) => ctx.runtimes.get(id),
    sessionID: session.id,
    number: 1,
    prompt: 'tidy the notes',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {},
  });

  invariant(started, 'the headless turn did not start');

  const run = await ctx.headless.waitForTurn(0);

  run.writeReading({
    kind: 'end',
    end: {
      kind: 'result',
      result: 'the notes are tidy',
      output: null,
      usage: buildMockTurnUsage(),
    },
  });

  run.exit(0);

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: {
      outcome: 'kept',
      path: git.work,
      reasons: ["unchecked: atc could not confirm that the session's process exited"],
    },
  });

  expect(existsSync(git.work)).toBeTrue();
});

test('it keeps the hold of a forget that waits on a late exit when a kill paused at its fleet write ends', async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness !== undefined);

  harness.holdExit();
  ctx.fleetWrites.startHold();

  const killing = ctx.forgetter.killSession(session.id, true);

  await ctx.fleetWrites.entered;

  const forgetting = ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  ctx.fleetWrites.release();

  await killing;

  await waitFor(() => {
    expect(harness.hasExitWaiters()).toBeTrue();
  });

  const heldWhileWaiting = ctx.manager.collectHeldSessions().includes(session);

  harness.emitExit({ exitCode: 143 });

  await forgetting;

  expect(heldWhileWaiting).toBeTrue();
});

test('it removes the folders of a killed session only once its harness exits late', async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-late-exit-' });

  const session = await ctx.manager.spawn({
    cwd: git.work,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const folder = join(ctx.stateDir, 'sessions', session.id);

  mkdirSync(folder, { recursive: true });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const [harness] = ctx.provider.harnesses;

  invariant(harness !== undefined);

  harness.holdExit();

  const path = realpathSync(git.work);

  const forgetting = ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  await waitFor(() => {
    expect(harness.hasExitWaiters()).toBeTrue();
  });

  const keptWhileRunning = { workspace: existsSync(git.work), folder: existsSync(folder) };

  harness.emitExit({ exitCode: 143 });

  const forgotten = await forgetting;

  expect(keptWhileRunning).toStrictEqual({ workspace: true, folder: true });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'removed', path, found: [] },
  });

  expect({ workspace: existsSync(git.work), folder: existsSync(folder) }).toStrictEqual({
    workspace: false,
    folder: false,
  });
});

test('it removes the folders of a session killed, revived and forgotten only once its first harness exits late', async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-revived-' });

  const session = await ctx.manager.spawn({
    cwd: git.work,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const folder = join(ctx.stateDir, 'sessions', session.id);

  mkdirSync(folder, { recursive: true });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const [firstHarness] = ctx.provider.harnesses;

  invariant(firstHarness !== undefined);

  session.agentSessionID = toAgentSessionID('c-worker');

  firstHarness.holdExit();

  await ctx.forgetter.killSession(session.id, true);

  const revived = await ctx.manager.adoptTerminal(session.id, 80, 24);

  invariant(revived !== null, 'the revive did not start a harness');

  const path = realpathSync(git.work);

  const forgetting = ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  await waitFor(() => {
    expect(firstHarness.hasExitWaiters()).toBeTrue();
  });

  const keptWhileRunning = { workspace: existsSync(git.work), folder: existsSync(folder) };

  firstHarness.emitExit({ exitCode: 143 });

  const forgotten = await forgetting;

  expect(keptWhileRunning).toStrictEqual({ workspace: true, folder: true });

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'removed', path, found: [] },
  });

  expect({ workspace: existsSync(git.work), folder: existsSync(folder) }).toStrictEqual({
    workspace: false,
    folder: false,
  });
});

test("it keeps a session's workspace while another forgotten session that ran in it has not exited", async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-shared-' });

  const owner = await ctx.manager.spawn({
    cwd: git.work,
    name: 'owner',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const guest = await ctx.manager.spawn({
    cwd: git.work,
    name: 'guest',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: owner.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    owner.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  const [, guestHarness] = ctx.provider.harnesses;

  invariant(guestHarness !== undefined);

  guestHarness.holdExit();

  const forgettingGuest = ctx.forgetter.forgetSession(
    guest.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  await waitFor(() => {
    expect(guestHarness.hasExitWaiters()).toBeTrue();
  });

  const forgotten = await ctx.forgetter.forgetSession(
    owner.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  guestHarness.emitExit({ exitCode: 143 });

  await forgettingGuest;

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: {
      outcome: 'kept',
      path: realpathSync(git.work),
      reasons: [`in use by session ${guest.id}`],
    },
  });

  expect(existsSync(git.work)).toBeTrue();
});

test('it keeps the workspace of a session whose host lost its harness without an exit', async () => {
  const ctx = await setupTest({ destroy: false });
  const git = await createGitFixture({ prefix: 'atc-forget-lost-' });

  const session = await ctx.manager.spawn({
    cwd: git.work,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.store.createMaterialization(
    {
      sessionID: session.id,
      target: 'local',
      directory: git.work,
      sourceKind: 'git',
      withheldEnv: [],
    },
    1000,
  );

  await ctx.store.updateMaterialization(
    session.id,
    { phase: 'ready', repoURL: 'https://example.com/shop.git', sha: git.sha, materializedAt: 2000 },
    2000,
  );

  ctx.provider.harnesses[0]?.emitExit({
    exitCode: 1,
    reason: 'ended',
    detail: 'reconnects ran out',
  });

  const forgotten = await ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  expect(forgotten).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: {
      outcome: 'kept',
      path: git.work,
      reasons: ["unchecked: atc could not confirm that the session's process exited"],
    },
  });

  expect(existsSync(git.work)).toBeTrue();
});

test("it removes a session's folders only once the stop of its message bridge resolves", async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const folder = join(ctx.stateDir, 'sessions', session.id);

  mkdirSync(folder, { recursive: true });

  const bridgeStop = Promise.withResolvers<undefined>();

  ctx.stopMessageBridge.mockImplementation(() => bridgeStop.promise);

  const forgetting = ctx.forgetter.forgetSession(
    session.id,
    undefined,
    { pinned: false, live: false },
    null,
  );

  await waitFor(() => {
    expect(ctx.stopMessageBridge).toHaveBeenCalledWith(session.id);
  });

  const keptWhileStopping = existsSync(folder);

  bridgeStop.resolve(undefined);

  await forgetting;

  expect(keptWhileStopping).toBeTrue();
  expect(existsSync(folder)).toBeFalse();
});

test("it leaves a session's state folder when the stop of its message bridge fails", async () => {
  const ctx = await setupTest({ destroy: false });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const folder = join(ctx.stateDir, 'sessions', session.id);

  mkdirSync(folder, { recursive: true });

  ctx.stopMessageBridge.mockImplementation(() =>
    Promise.reject(new Error('the app server did not stop')),
  );

  await ctx.forgetter.forgetSession(session.id, undefined, { pinned: false, live: false }, null);

  expect(existsSync(folder)).toBeTrue();
});

test("it ends a stopped headless session's running turn, and puts the host to sleep once its process exits", async () => {
  const ctx = await setupTest({ destroy: false, suspend: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    mode: 'headless',
  });

  ctx.headless.holdKilledExits();

  const started = startHeadlessTurn({
    manager: ctx.manager,
    findRuntime: (id) => ctx.runtimes.get(id),
    sessionID: session.id,
    number: 1,
    prompt: 'tidy the notes',
    recordTurnEvent: () => {},
    reporterSocket: join(ctx.directory, 'reporter.sock'),
    stateDir: ctx.directory,
    onEnded: () => {},
  });

  invariant(started, 'the headless turn did not start');

  const turn = await ctx.headless.waitForTurn(0);
  const outcome = await ctx.forgetter.killSession(session.id, true);

  const whileRunning = [...ctx.provider.suspended];

  turn.exit(null);

  await waitFor(() => {
    expect(ctx.provider.suspended).toHaveLength(1);
  });

  expect({ outcome, whileRunning, killed: turn.isKilled() }).toStrictEqual({
    outcome: 'stopped',
    whileRunning: [],
    killed: true,
  });
});

test('it leaves a stopped headless session alone on a target whose identity changed since it started', async () => {
  const ctx = await setupTest({ destroy: false, suspend: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    mode: 'headless',
  });

  session.targetIdentity = 'local-pty:replaced';

  const outcome = await ctx.forgetter.killSession(session.id, true);

  expect({ outcome, suspended: ctx.provider.suspended }).toStrictEqual({
    outcome: 'stopped',
    suspended: [],
  });
});
