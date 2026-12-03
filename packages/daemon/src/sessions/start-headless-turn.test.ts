import { expect, mock, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import type { AdapterEvent } from '@atc/protocol';
import { createStateStore } from '@atc/store';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { toAgentSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubHeadlessRunner } from '../test-utils/build-stub-headless-runner';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createPublishedRecords } from './create-published-records';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { startHeadlessTurn } from './start-headless-turn';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-start-headless-turn-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await createStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const headless = buildStubHeadlessRunner();

  const runtimes = new Map<SessionID, SessionRuntime>();

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [{ ...buildStubHarnessAdapter(), headlessRunner: headless.runner }],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({ kind: 'local-pty', runCommand: runLocalCommand }),
      }),
    ],
    events: {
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

  manager.records = createPublishedRecords({
    store,
    daemonID: store.daemonID,
    localDir: join(temporaryDirectory.path, 'records'),
    ghBin: 'gh',
    now: () => 0,
  });

  const recordTurnEvent = mock<(sessionID: SessionID, ev: Readonly<AdapterEvent>) => void>();

  return {
    directory: temporaryDirectory.path,
    manager,
    headless,
    recordTurnEvent,
    runtimes,
    startTurn: (sessionID: SessionID, prompt: string) =>
      startHeadlessTurn({
        manager,
        findRuntime: (id) => runtimes.get(id),
        sessionID,
        prompt,
        recordTurnEvent,
        reporterSocket: join(temporaryDirectory.path, 'reporter.sock'),
      }),
  };
}

test('it starts a headless run that resumes the agent session of the session', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);

  const started = ctx.startTurn(session.id, 'keep going');

  expect(started).toBeTrue();

  expect(ctx.headless.runs.map((run) => run.request)).toStrictEqual([
    {
      cwd: ctx.directory,
      prompt: 'keep going',
      resume: toAgentSessionID('a-1'),
      sessionID: session.id,
      reporterSocket: join(ctx.directory, 'reporter.sock'),
      recordPath: join(ctx.directory, 'records', `${session.id}.json`),
    },
  ]);
});

test('it starts a headless run with the plugin folders the spawn kept', async () => {
  const ctx = await setupTest();

  const pluginDir = join(ctx.directory, 'plugins', 'band');

  mkdirSync(pluginDir, { recursive: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    overrides: { pluginDirs: [pluginDir] },
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  expect(ctx.headless.runs.map((run) => run.request.pluginDirs)).toStrictEqual([[pluginDir]]);
});

test('it starts a headless run without the credential of the workspace of the session', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    target: 'local',
    materialize: async (host) => {
      await host.readyHost(1);

      return {
        workspace: {
          repoURL: 'https://example.test/harbor.git',
          sha: 'a1b2c3d',
          materializedAt: 0,
        },
        branch: 'main',
        withheldEnv: ['WORKSPACE_CRED', 'GIT_ASKPASS'],
      };
    },
    answer: () => {},
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  expect(ctx.headless.runs.map((run) => run.request.withheldEnv)).toStrictEqual([
    ['WORKSPACE_CRED', 'GIT_ASKPASS'],
  ]);
});

test('it marks the session as working and records the prompt in the event trail', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  expect(ctx.recordTurnEvent).toHaveBeenCalledExactlyOnceWith(session.id, {
    kind: 'working',
    detail: 'keep going',
  });

  expect({ state: session.state, lastMsg: session.lastMsg }).toStrictEqual({
    state: 'working',
    lastMsg: 'headless turn running',
  });
});

test('it reports a finished turn as done with its whole final message as the result', async () => {
  const ctx = await setupTest();

  const result = `Fixed the auth bug.\n\n${'The token refresh now retries once. '.repeat(10)}`;

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onDone(result);

  expect({ state: session.state, result: session.result }).toStrictEqual({
    state: 'done',
    result,
  });
});

test('it shows the final message of a finished turn as the latest message and detail', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onDone('all green after the retry fix');

  expect({ lastMsg: session.lastMsg, lastDetail: session.lastDetail }).toStrictEqual({
    lastMsg: 'all green after the retry fix',
    lastDetail: 'all green after the retry fix',
  });
});

test('it records the finish of a turn in the event trail', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onDone('all green');

  expect(ctx.recordTurnEvent).toHaveBeenLastCalledWith(session.id, {
    kind: 'done',
    detail: 'all green',
  });
});

test('it reports a failed turn as an error with its message', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'keep going');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onFailed('stuck on a decision');

  expect({ state: session.state, lastMsg: session.lastMsg }).toStrictEqual({
    state: 'error',
    lastMsg: 'stuck on a decision',
  });

  expect(ctx.recordTurnEvent).toHaveBeenLastCalledWith(session.id, {
    kind: 'error',
    message: 'stuck on a decision',
    detail: 'stuck on a decision',
  });
});

test('it starts the next turn once a turn finishes', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const [run] = ctx.headless.runs;

  invariant(run);

  run.events.onDone('done');

  const started = ctx.startTurn(session.id, 'second');

  expect(started).toBeTrue();
  expect(ctx.headless.runs.map((each) => each.request.prompt)).toStrictEqual(['first', 'second']);
});

test('it starts no second run while a turn still runs', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn(session.id, 'first');

  const second = ctx.startTurn(session.id, 'second');

  expect(second).toBeFalse();
  expect(ctx.headless.runs).toHaveLength(1);
});
