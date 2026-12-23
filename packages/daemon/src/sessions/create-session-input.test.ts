import { expect, mock, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { AgentAdapter } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import type { TurnRecord } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { createScreenModel } from './create-screen-model';
import { createSessionInput } from './create-session-input';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSessionTurns } from './create-session-turns';
import { MENU_TIMING } from './menu-terminal';

interface SetupTestConfig {
  readonly adapter: AgentAdapter;
}

async function setupTest(config: SetupTestConfig) {
  const temporaryDirectory = createTempDir('atc-session-input-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const runtimes = new Map<SessionID, SessionRuntime>();

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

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
        provider,
      }),
    ],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
      onBoot: (session, cols, rows) => {
        const runtime = runtimes.get(session.id);

        if (runtime !== undefined) {
          runtime.screen ??= createScreenModel(cols, rows);
        }
      },
      onOutput: (session, data) => {
        runtimes.get(session.id)?.screen?.record(data);
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const startTurn = mock<
    (sessionID: SessionID, number: number, prompt: string, onEnded: () => void) => boolean
  >(() => true);

  const recordTurn = mock<
    (sessionID: SessionID, ev: Readonly<AdapterEvent> | null, turn: TurnRecord) => Promise<void>
  >(() => Promise.resolve());

  const turns = createSessionTurns({
    manager,
    store,
    findRuntime: (id) => runtimes.get(id),
    startTurn,
    recordTurn,
  });

  const input = createSessionInput({
    manager,
    clock: buildStubClock(1_000_000),
    findRuntime: (id) => runtimes.get(id),
    menuTiming: MENU_TIMING,
    turns,
  });

  return {
    directory: temporaryDirectory.path,
    store,
    provider,
    manager,
    runtimes,
    startTurn,
    recordTurn,
    input,
  };
}

test('it writes raw input to the terminal of the session', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const written = ctx.input.writeSessionInput(session.id, 'y');
  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  expect(written).toBe('ok');
  expect(harness.written).toStrictEqual(['y']);
});

test('it refuses input for a session the manager does not hold', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  expect(ctx.input.writeSessionInput(toSessionID('s-gone'), 'y')).toBe('missing');
});

test('it refuses input for a session whose terminal has ended', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 1 });

  await waitFor(() => {
    expect(ctx.manager.sessions.find((x) => x.id === session.id)?.pty).toBeNull();
  });

  expect(ctx.input.writeSessionInput(session.id, 'y')).toBe('dead');
});

test('it starts a headless turn with the input as its prompt', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  ctx.manager.yankHeadless(session.id);

  const written = ctx.input.writeSessionInput(session.id, 'run the linter\n');

  expect(written).toBe('ok');

  await waitFor(() => {
    expect(ctx.startTurn).toHaveBeenCalledExactlyOnceWith(
      session.id,
      1,
      'run the linter',
      expect.any(Function),
    );
  });
});

test('it starts the next turn of a stopped headless session from its line, and lists it as running again', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  ctx.manager.yankHeadless(session.id);

  await ctx.manager.kill(session.id, true);

  const written = await ctx.input.writeSessionLine(session.id, 'count the notes', null, () => true);

  expect(written).toStrictEqual({ turn: 1 });

  expect({ state: session.state, desired: session.desired }).toStrictEqual({
    state: 'done',
    desired: 'run',
  });

  await waitFor(() => {
    expect(ctx.startTurn).toHaveBeenCalledExactlyOnceWith(
      session.id,
      1,
      'count the notes',
      expect.any(Function),
    );
  });
});

test('it starts a turn for a headless session that a restart cut before its agent reported a conversation', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = ctx.manager.restore({
    sessionID: toSessionID('s-first'),
    name: 'worker',
    cwd: ctx.directory,
    agent: 'claude',
    target: 'local',
    targetIdentity: 'local-pty:test',
    mode: 'headless',
  });

  const written = await ctx.input.writeSessionLine(session.id, 'write the notes', null, () => true);

  expect(written).toStrictEqual({ turn: 1 });
});

test('it queues input for a headless session behind its running turn', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  ctx.manager.yankHeadless(session.id);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.headlessRun = { stop: () => Promise.resolve(), abandon: () => {} };

  const written = await ctx.input.writeSessionLine(session.id, 'run the linter', null, () => true);

  expect(written).toStrictEqual({ turn: 1 });

  expect(runtime.queuedTurns).toStrictEqual([
    { number: 1, prompt: 'run the linter', isHandoff: false, isStored: true },
  ]);

  expect(ctx.startTurn).not.toHaveBeenCalled();
});

test('it refuses input for a headless session once its plugin folder is gone, starting no turn', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const folder = join(ctx.directory, 'plugins', 'band');

  mkdirSync(folder, { recursive: true });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
    resume: toAgentSessionID('a-1'),
    overrides: { pluginDirs: [folder] },
  });

  ctx.manager.yankHeadless(session.id);

  rmSync(folder, { recursive: true });

  expect(() => ctx.input.writeSessionInput(session.id, 'next task\n')).toThrow(
    expect.objectContaining({
      code: 'bad_args',
      message: `plugin folder '${folder}' does not exist`,
    }),
  );

  expect(ctx.startTurn).not.toHaveBeenCalled();
});

test('it ends a headless turn that cannot start as failed', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  session.agentSessionID = toAgentSessionID('a-1');

  ctx.manager.yankHeadless(session.id);
  ctx.startTurn.mockReturnValue(false);

  await ctx.input.writeSessionLine(session.id, 'run the linter', null, () => true);

  expect(ctx.recordTurn).toHaveBeenCalledExactlyOnceWith(session.id, null, {
    kind: 'ended',
    number: 1,
    end: {
      kind: 'failed',
      reason: 'process_lost',
      detail: 'the session could not start the turn',
      usage: null,
    },
  });
});

test("it stores a terminal line's turn before it types the line, for an agent that reports turns", async () => {
  const ctx = await setupTest({ adapter: { ...buildStubHarnessAdapter(), reportsTurns: true } });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const written = await ctx.input.writeSessionLine(
    session.id,
    'fix the build',
    'turn-e1',
    () => true,
  );

  expect(written).toStrictEqual({ turn: 1 });

  const stored = await ctx.store.readTurnByEffect('turn-e1');

  expect(stored).toStrictEqual({ sessionID: session.id, number: 1 });
});

test('it ends the queued turn of a line that never reached the terminal', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      reportsTurns: true,
      findMenu: () => null,
      planLineInput: (text) => [text, { pauseMs: 50 }, '\r'],
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const written = ctx.input.writeSessionLine(session.id, 'fix the build', null, () => true);

  await waitFor(() => {
    expect(ctx.provider.harnesses[0]?.written).toStrictEqual(['fix the build']);
  });

  session.state = 'blocked';
  session.kind = 'permission';

  const result = await written;

  expect(result).toBe('permission_pending');

  expect(ctx.recordTurn).toHaveBeenCalledExactlyOnceWith(session.id, null, {
    kind: 'ended',
    number: 1,
    end: {
      kind: 'failed',
      reason: 'process_lost',
      detail: 'the line never reached the terminal',
      usage: null,
    },
  });
});

test('it types a line and its submit key into the terminal', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const written = await ctx.input.writeSessionLine(session.id, 'fix the build', null, () => true);

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  expect(written).toStrictEqual({ turn: null });
  expect(harness.written).toStrictEqual(['fix the build\n']);
});

test('it types a line as the agent plans it', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      planLineInput: (text) => [text, '\r'],
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  await ctx.input.writeSessionLine(session.id, 'fix the build', null, () => true);

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  expect(harness.written).toStrictEqual(['fix the build', '\r']);
});

test.each(['claude', 'codex', 'grok'])(
  'it refuses a line while a permission prompt is pending on a %s session',
  async (id) => {
    const ctx = await setupTest({
      adapter: { ...buildStubHarnessAdapter({ id }), findMenu: () => null },
    });

    const session = await ctx.manager.spawn({
      cwd: ctx.directory,
      name: 'worker',
      prompt: '',
      agent: id,
      cols: 80,
      rows: 24,
    });

    session.state = 'blocked';
    session.kind = 'permission';

    const written = await ctx.input.writeSessionLine(session.id, 'fix the build', null, () => true);

    const [harness] = ctx.provider.harnesses;

    invariant(harness);

    expect(written).toBe('permission_pending');
    expect(harness.written).toBeEmpty();
  },
);

test('it refuses a queued line when a permission prompt opens before its turn', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      findMenu: () => null,
      planLineInput: (text) => [text, { pauseMs: 50 }, '\r'],
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const first = ctx.input.writeSessionLine(session.id, 'first line', null, () => true);
  const second = ctx.input.writeSessionLine(session.id, 'second line', null, () => true);

  session.state = 'blocked';
  session.kind = 'permission';

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  const firstResult = await first;
  const secondResult = await second;

  expect(firstResult).toBe('permission_pending');
  expect(secondResult).toBe('permission_pending');
  expect(harness.written).not.toContain('\r');
  expect(harness.written).not.toContain('second line');
});

test.each(['claude', 'codex', 'grok'])(
  'it takes a line while a permission prompt is pending on a %s session that reads no menu',
  async (id) => {
    const ctx = await setupTest({ adapter: buildStubHarnessAdapter({ id }) });

    const session = await ctx.manager.spawn({
      cwd: ctx.directory,
      name: 'worker',
      prompt: '',
      agent: id,
      cols: 80,
      rows: 24,
    });

    session.state = 'blocked';
    session.kind = 'permission';

    const written = await ctx.input.writeSessionLine(session.id, 'fix the build', null, () => true);

    const [harness] = ctx.provider.harnesses;

    invariant(harness);

    expect(written).toStrictEqual({ turn: null });
    expect(harness.written).toStrictEqual(['fix the build\n']);
  },
);

test('it refuses a line for a session the manager does not hold', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const written = await ctx.input.writeSessionLine(
    toSessionID('s-gone'),
    'fix the build',
    null,
    () => true,
  );

  expect(written).toBe('missing');
});

test('it reads the screen of the session as text', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('all checks green');

  const screen = await ctx.input.readSessionScreen(session.id);

  invariant(typeof screen === 'object');

  expect(screen.text).toInclude('all checks green');
  expect(screen.cols).toBe(80);
});

test('it reads no screen for a session the manager does not hold', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });
  const screen = await ctx.input.readSessionScreen(toSessionID('s-gone'));

  expect(screen).toBe('missing');
});

test('it reads the menu the screen of the session shows', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      findMenu: (text) =>
        text.includes('Apply the patch?')
          ? {
              text: 'Apply the patch?',
              options: [
                { label: 'Yes', checked: null },
                { label: 'No', checked: null },
              ],
              highlighted: 0,
            }
          : null,
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Apply the patch?');

  const menu = await ctx.input.readSessionMenu(session.id);

  expect(menu).toMatchObject({
    text: 'Apply the patch?',
    options: [
      { option: 1, label: 'Yes', checked: null, highlighted: true },
      { option: 2, label: 'No', checked: null, highlighted: false },
    ],
  });
});

test('it reads no menu when the session leaves blocked while the screen is captured', async () => {
  const ctx = await setupTest({
    adapter: {
      ...buildStubHarnessAdapter(),
      promptsReportBlocked: true,
      findMenu: (text) =>
        text.includes('Apply the patch?')
          ? {
              text: 'Apply the patch?',
              options: [
                { label: 'Yes', checked: null },
                { label: 'No', checked: null },
              ],
              highlighted: 0,
            }
          : null,
    },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitData('Apply the patch?');

  session.state = 'blocked';

  const screen = ctx.runtimes.get(session.id)?.screen;

  invariant(screen);

  const runtime = ctx.runtimes.get(session.id);

  invariant(runtime);

  runtime.screen = {
    ...screen,
    captureText: async () => {
      const shown = await screen.captureText();

      session.state = 'idle';

      return shown;
    },
  };

  const menu = await ctx.input.readSessionMenu(session.id);

  expect(menu).toBeNull();
});

test('it reads no menu when the screen shows none', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), findMenu: () => null },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const menu = await ctx.input.readSessionMenu(session.id);

  expect(menu).toBeNull();
});

test('it refuses a menu read for an agent that finds no menus', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const menu = await ctx.input.readSessionMenu(session.id);

  expect(menu).toBe('unsupported');
});

test('it refuses a menu read for a session the manager does not hold', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });
  const menu = await ctx.input.readSessionMenu(toSessionID('s-gone'));

  expect(menu).toBe('missing');
});

test('it refuses a menu choice whose token matches no menu on the screen', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), findMenu: () => null },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const chosen = ctx.input.applySessionMenuChoice(session.id, {
    menuToken: 'm-stale',
    option: 1,
    label: 'Yes',
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  await expect(chosen).rejects.toMatchObject({ code: 'menu_changed' });

  expect(harness.written).toBeEmpty();
});

test('it refuses a menu choice for an agent that finds no menus', async () => {
  const ctx = await setupTest({ adapter: buildStubHarnessAdapter() });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const chosen = await ctx.input.applySessionMenuChoice(session.id, {
    menuToken: 'm-stale',
    key: 'escape',
  });

  expect(chosen).toBe('unsupported');
});

test('it refuses a menu choice for a session whose terminal has ended', async () => {
  const ctx = await setupTest({
    adapter: { ...buildStubHarnessAdapter(), findMenu: () => null },
  });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  harness.emitExit({ exitCode: 1 });

  await waitFor(() => {
    expect(ctx.manager.sessions.find((x) => x.id === session.id)?.pty).toBeNull();
  });

  const chosen = await ctx.input.applySessionMenuChoice(session.id, {
    menuToken: 'm-stale',
    key: 'escape',
  });

  expect(chosen).toBe('dead');
});

test('it refuses a terminal line whose terminal exits while its turn is stored', async () => {
  const ctx = await setupTest({ adapter: { ...buildStubHarnessAdapter(), reportsTurns: true } });

  const session = await ctx.manager.spawn({
    cwd: ctx.directory,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = ctx.provider.harnesses;

  invariant(harness);

  const written = ctx.input.writeSessionLine(session.id, 'fix the build', null, () => true);

  harness.emitExit({ exitCode: 1 });

  const result = await written;

  expect(result).toBe('dead');
});
