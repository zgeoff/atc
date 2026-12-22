import { expect, mock, test } from 'bun:test';
import { join } from 'node:path';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createSessionManager } from './create-session-manager';
import { yankSessionHeadless } from './yank-session-headless';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-yank-session-headless-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [buildStubHarnessAdapter()],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const emitChange = mock<() => void>();
  const onEvent = mock<(kind: string, session: unknown) => void>();
  const tryWriteFleet = mock(() => Promise.resolve(true));

  return {
    directory: temporaryDirectory.path,
    manager,
    provider,
    emitChange,
    onEvent,
    tryWriteFleet,
    yank: (id: ReturnType<typeof toSessionID>) =>
      yankSessionHeadless(
        {
          registry: manager,
          fleet: { emitChange, tryWriteFleet },
          callbacks: { background: manager.background, onEvent },
        },
        id,
      ),
  };
}

test('it turns a terminal session into a running headless session and ends its terminal', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const yanked = ctx.yank(session.id);

  expect(yanked).toBe(session);

  expect({
    mode: session.mode,
    pty: session.pty,
    state: session.state,
    lastMsg: session.lastMsg,
  }).toStrictEqual({
    mode: 'headless',
    pty: null,
    state: 'working',
    lastMsg: 'ejected to headless',
  });
});

test('it kills the terminal process of the session it turns headless', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  ctx.yank(session.id);

  await waitFor(() => {
    expect(harness.readExit()).not.toBeNull();
  });
});

test('it reports the change of state and of the fleet once a session turns headless', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.yank(session.id);

  expect(ctx.onEvent).toHaveBeenCalledWith('state', session);
  expect(ctx.emitChange).toHaveBeenCalled();
});

test('it saves the session it turns headless', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
  });

  ctx.yank(session.id);

  expect(ctx.tryWriteFleet).toHaveBeenCalledExactlyOnceWith(session.id);
});

test('it leaves a session that never reported an agent session id as it is', async () => {
  const ctx = await setupTest();

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const yanked = ctx.yank(session.id);

  expect(yanked).toBeNull();
  expect(session.mode).toBe('pty');
});

test('it yanks no session the registry does not hold', async () => {
  const ctx = await setupTest();

  expect(ctx.yank(toSessionID('s-gone'))).toBeNull();
});
