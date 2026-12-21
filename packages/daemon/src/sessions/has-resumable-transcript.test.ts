import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AgentAdapter } from '@atc/plugin-api';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubLog } from '../test-utils/build-stub-log';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionManager } from './create-session-manager';
import { hasResumableTranscript } from './has-resumable-transcript';

interface SetupTestConfig {
  readonly adapter: AgentAdapter;

  readonly remote: boolean;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-resumable-transcript-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [config.adapter],
    targets: [
      buildMockExecutionTarget({
        id: 'local',
        identity: 'local-pty:test',
        provider: buildStubMemoryProvider({
          kind: 'local-pty',
          remote: config.remote,
          guest: { directory: '/srv/orchard-guest', atc: null },
        }),
      }),
    ],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  manager.log = buildStubLog().log;

  return { directory: temporaryDirectory.path, manager };
}

test('it asks the agent whether it can resume the conversation of a local session', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      canResume: (opts) => opts.agentSessionID === 'a-1',
    },
    remote: false,
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  expect(
    hasResumableTranscript(ctx.manager, session.id, ctx.manager.findSessionAdapter),
  ).toBeTrue();
});

test('it finds a local session resumable only when its agent says so', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), canResume: () => false },
    remote: false,
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  expect(
    hasResumableTranscript(ctx.manager, session.id, ctx.manager.findSessionAdapter),
  ).toBeFalse();
});

test('it finds a remote session resumable once it holds an agent session id', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), canResume: () => false },
    remote: true,
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  expect(
    hasResumableTranscript(ctx.manager, session.id, ctx.manager.findSessionAdapter),
  ).toBeTrue();
});

test('it finds a remote session without an agent session id not resumable', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter(), remote: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  expect(
    hasResumableTranscript(ctx.manager, session.id, ctx.manager.findSessionAdapter),
  ).toBeFalse();
});

test('it finds a session the manager does not hold not resumable', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter(), remote: false });

  expect(
    hasResumableTranscript(ctx.manager, toSessionID('s-gone'), ctx.manager.findSessionAdapter),
  ).toBeFalse();
});

test('it asks the adapter the caller picks, not the one the session started with', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), canResume: () => false },
    remote: false,
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const current: AgentAdapter = { ...buildStubHarnessAdapter(), canResume: () => true };

  expect(hasResumableTranscript(ctx.manager, session.id, () => current)).toBeTrue();
});
