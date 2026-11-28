import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AgentAdapter } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import { createStateStore } from '@atc/store';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import type { SessionID } from '@atcx/contract';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStatusSequence as report } from '../test-utils/build-status-sequence';
import { buildStubHarnessAdapter } from '../test-utils/build-stub-harness-adapter';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { encodeStatusText as encode } from '../test-utils/encode-status-text';
import { createSessionManager } from './create-session-manager';
import { createSessionRuntime } from './create-session-runtime';
import type { SessionRuntime } from './create-session-runtime';
import { createSessionStatus } from './create-session-status';

interface SetupTestConfig {
  readonly hooks?: Readonly<Record<string, readonly Readonly<AdapterEvent>[]>>;
  readonly screenDetector?: NonNullable<AgentAdapter['screenDetector']>;
}

async function setupTest(config: SetupTestConfig = {}) {
  const temporaryDirectory = createTempDir('atc-session-status-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const store = await createStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const runtimes = new Map<SessionID, SessionRuntime>();

  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const adapter = {
    ...buildStubHarnessAdapter({ hooks: config.hooks ?? {} }),
    screenDetector: config.screenDetector ?? null,
  };

  const manager = createSessionManager({
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    events: {
      onEvent: (kind, session) => {
        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
      onBoot: (session) => {
        runtimes.get(session.id)?.resetBoot({ cols: 80, rows: 24 });
      },
      onOutput: (session, data) => {
        status.readOutput(session, data);
      },
    },
  });

  registerTestCleanup(() => {
    manager.detachAll();
  });

  const status = createSessionStatus({ manager, findRuntime: (id) => runtimes.get(id) });

  const session = await manager.spawn({
    cwd: temporaryDirectory.path,
    name: 'worker',
    prompt: '',
    cols: 80,
    rows: 24,
  });

  const [harness] = provider.harnesses;

  invariant(harness);

  return { manager, status, session, harness, runtimes };
}

test('it takes the state, kind and message of a session from its reports', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(
    report(`state=blocked:kind=permission:app=claude-code:msg=${encode('approve Bash: uname')}`),
  );

  expect([ctx.session.state, ctx.session.kind, ctx.session.lastMsg]).toStrictEqual([
    'blocked',
    'permission',
    'approve Bash: uname',
  ]);
});

test('it takes the progress from a report and drops it with the next state', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=working:progress=40'));

  const during = ctx.session.progress;

  ctx.harness.emitData(report('state=done'));

  expect([during, ctx.session.progress]).toStrictEqual([40, undefined]);
});

test('it keeps the last message when a report has none', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report(`state=working:msg=${encode('Thinking')}`));
  ctx.harness.emitData(report('state=done'));

  expect([ctx.session.state, ctx.session.lastMsg]).toStrictEqual(['done', 'Thinking']);
});

test('it ignores a report that the protocol refuses', async () => {
  const ctx = await setupTest();

  const before = ctx.session.state;

  ctx.harness.emitData(report('state=sleeping'));
  ctx.harness.emitData(report(`state=done:msg=${encode('bad\nmsg')}`));

  expect([ctx.session.state, ctx.session.isStatusReporting]).toStrictEqual([before, undefined]);
});

test('it makes a finished turn idle for a session the owner has open', async () => {
  const ctx = await setupTest();

  ctx.manager.watchedIDs.add(ctx.session.id);
  ctx.harness.emitData(report('state=done'));

  expect(ctx.session.state).toBe('idle');
});

test('it leaves a finished turn done for a session nobody watches', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=done'));

  expect(ctx.session.state).toBe('done');
});

test('it takes the state of a session from its root record, not a child', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=idle'));
  ctx.harness.emitData(report(`state=working:id=b5y9do8b7:title=${encode('sleep 30')}`));

  expect(ctx.session.state).toBe('idle');
});

test('it keeps a child record that the root does not hold', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report(`state=working:id=b5y9do8b7:title=${encode('sleep 30')}`));

  expect(ctx.runtimes.get(ctx.session.id)?.statusRecords.collectChildren()).toMatchObject([
    { id: 'b5y9do8b7', title: 'sleep 30' },
  ]);
});

test('it drops every record on a full reset and keeps the state', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=working'));
  ctx.harness.emitData('\u001Bc');

  expect([
    ctx.runtimes.get(ctx.session.id)?.statusRecords.findRoot(),
    ctx.session.state,
  ]).toStrictEqual([null, 'working']);
});

test('it ends the working and blocked records when the process ends', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=working'));
  ctx.harness.emitData(report('state=done:id=a'));
  ctx.harness.emitData(report('state=blocked:id=b'));
  ctx.status.dropUnfinished(ctx.session.id);

  const runtime = ctx.runtimes.get(ctx.session.id);

  expect([
    runtime?.statusRecords.findRoot(),
    runtime?.statusRecords.collectChildren(),
  ]).toStrictEqual([null, [expect.objectContaining({ id: 'a', state: 'done' })]]);
});

test('it reads each state of a Claude Code turn in order', async () => {
  const ctx = await setupTest();

  const seen: unknown[] = [];
  const initialMessage = ctx.session.lastMsg;

  const send = (body: string): void => {
    ctx.harness.emitData(report(body));
    seen.push([ctx.session.state, ctx.session.kind, ctx.session.lastMsg]);
  };

  send('state=idle:app=claude-code');
  send(`state=working:app=claude-code:msg=${encode('Writing current date into stamp.txt')}`);

  send(
    `state=blocked:kind=permission:app=claude-code:msg=${encode('approve Bash: uname -a | tee uname.txt')}`,
  );

  send('state=idle:app=claude-code');
  send(`state=working:app=claude-code:msg=${encode('Thinking')}`);
  send(`state=done:app=claude-code:msg=${encode('Turn complete')}`);
  send(`state=working:app=claude-code:msg=${encode('1 shell still running')}`);
  send(`state=working:app=claude-code:id=b5y9do8b7:title=${encode('sleep 5')}`);
  send('state=clear:app=claude-code:id=b5y9do8b7');
  send('state=done:app=claude-code');
  send('state=clear');

  expect(seen).toStrictEqual([
    ['idle', undefined, initialMessage],
    ['working', undefined, 'Writing current date into stamp.txt'],
    ['blocked', 'permission', 'approve Bash: uname -a | tee uname.txt'],
    ['idle', undefined, 'approve Bash: uname -a | tee uname.txt'],
    ['working', undefined, 'Thinking'],
    ['done', undefined, 'Turn complete'],
    ['working', undefined, '1 shell still running'],
    ['working', undefined, '1 shell still running'],
    ['working', undefined, '1 shell still running'],
    ['done', undefined, '1 shell still running'],
    ['done', undefined, '1 shell still running'],
  ]);
});

test('it keeps the screen in charge of a start-up dialog until the agent starts', async () => {
  const ctx = await setupTest({
    screenDetector: { detectAttention: () => null, untilAgentStart: true },
  });

  const runtime = ctx.runtimes.get(ctx.session.id);

  invariant(runtime);

  ctx.manager.updateAttention(ctx.session.id, 'blocked', 'waiting at a prompt');

  runtime.needsYouFromScreen = true;

  ctx.harness.emitData(report('state=idle:app=claude-code'));

  const during = ctx.session.state;

  runtime.needsYouFromScreen = false;
  runtime.startedAt = 1;

  ctx.status.reapply(ctx.session.id);

  expect([during, ctx.session.state]).toStrictEqual(['blocked', 'idle']);
});

test('it stops the hooks from setting the state of a session that reports', async () => {
  const ctx = await setupTest({
    hooks: { Stop: [{ kind: 'done', result: 'all done' }], Notification: [{ kind: 'blocked' }] },
  });

  ctx.harness.emitData(report('state=working'));
  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'Notification', payload: {} });
  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'Stop', payload: {} });

  expect([ctx.session.state, ctx.session.result]).toStrictEqual(['working', 'all done']);
});

test('it keeps the hooks in charge of a session that never reports', async () => {
  const ctx = await setupTest({ hooks: { Stop: [{ kind: 'done' }] } });

  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'Stop', payload: {} });

  expect(ctx.session.state).toBe('done');
});
