import { expect, test } from 'bun:test';
import { join } from 'node:path';
import type { AgentAdapter } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { toAgentSessionID } from '@atcx/contract';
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

  const store = await openTestStateStore(dbPath);

  registerTestCleanup(() => store.stop());

  const runtimes = new Map<SessionID, SessionRuntime>();

  const emittedKinds: string[] = [];
  const provider = buildStubMemoryProvider({ kind: 'local-pty' });

  const adapter = {
    ...buildStubHarnessAdapter({ hooks: config.hooks ?? {} }),
    screenDetector: config.screenDetector ?? null,
  };

  const manager = createSessionManager({
    legacyBrokerPlaceholders: [],
    fallback: null,
    store,
    statusPath: join(temporaryDirectory.path, 'status.json'),
    adapters: [adapter],
    targets: [buildMockExecutionTarget({ id: 'local', identity: 'local-pty:test', provider })],
    events: {
      onEvent: (kind, session) => {
        emittedKinds.push(kind);

        if (kind === 'added') {
          runtimes.set(session.id, createSessionRuntime());
        }
      },
      onBoot: (session) => {
        runtimes.get(session.id)?.resetBoot({ cols: 80, rows: 24 });
      },
      onOutput: (session, data) => {
        status.writeStatusReplies(session, data);
      },
      onProcessEnded: (session) => {
        runtimes.get(session.id)?.endProcess();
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

  return { manager, status, session, harness, runtimes, emittedKinds };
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

test('it replaces the message with its own when a report has none', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report(`state=working:msg=${encode('Thinking')}`));
  ctx.harness.emitData(report('state=done'));

  expect([ctx.session.state, ctx.session.lastMsg]).toStrictEqual(['done', 'turn done']);
});

test('it leaves no kind or old message after a blocked report is followed by an idle one', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report(`state=blocked:kind=permission:msg=${encode('approve Bash')}`));
  ctx.harness.emitData(report('state=idle'));

  expect([ctx.session.state, ctx.session.kind, ctx.session.lastMsg]).toStrictEqual([
    'idle',
    undefined,
    'waiting for a prompt',
  ]);
});

test('it makes a session idle with no kind when the clear removes its blocked root', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report(`state=blocked:kind=question:msg=${encode('pick one')}`));
  ctx.harness.emitData(report('state=clear'));

  expect([ctx.session.state, ctx.session.kind, ctx.session.lastMsg]).toStrictEqual([
    'idle',
    undefined,
    'waiting for a prompt',
  ]);
});

test('it keeps a finished turn when the clear removes its done root', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=done'));
  ctx.harness.emitData(report('state=clear'));

  expect(ctx.session.state).toBe('done');
});

test('it makes a working session idle when the record limit evicts its root', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=working'));

  for (let index = 0; index < 256; index += 1) {
    ctx.harness.emitData(report(`state=working:id=child${index}`));
  }

  expect(ctx.session.state).toBe('idle');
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

test('it drops every record on a full reset and makes a working session idle', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=working'));
  ctx.harness.emitData('\u001Bc');

  expect([
    ctx.runtimes.get(ctx.session.id)?.statusRecords.findRoot(),
    ctx.session.state,
  ]).toStrictEqual([null, 'idle']);
});

test('it reads each state of a Claude Code turn in order', async () => {
  const ctx = await setupTest();

  const seen: unknown[] = [];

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

  ctx.harness.emitExit({ exitCode: 0 });
  seen.push([ctx.session.state, ctx.session.kind, ctx.session.lastMsg]);

  expect(seen).toStrictEqual([
    ['idle', undefined, 'waiting for a prompt'],
    ['working', undefined, 'Writing current date into stamp.txt'],
    ['blocked', 'permission', 'approve Bash: uname -a | tee uname.txt'],
    ['idle', undefined, 'waiting for a prompt'],
    ['working', undefined, 'Thinking'],
    ['done', undefined, 'Turn complete'],
    ['working', undefined, '1 shell still running'],
    ['working', undefined, '1 shell still running'],
    ['working', undefined, '1 shell still running'],
    ['done', undefined, 'turn done'],
    ['done', undefined, 'turn done'],
    ['exited', undefined, 'process exited'],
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

test('it keeps the message of the last report when the session-ended hook arrives', async () => {
  const ctx = await setupTest({ hooks: { SessionEnd: [{ kind: 'ended' }] } });

  ctx.harness.emitData(report(`state=working:msg=${encode('Thinking')}`));
  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'SessionEnd', payload: {} });

  expect(ctx.session.lastMsg).toBe('Thinking');
});

test('it keeps the message of a kill when the session-ended hook arrives after it', async () => {
  const ctx = await setupTest({ hooks: { SessionEnd: [{ kind: 'ended' }] } });

  await ctx.manager.kill(ctx.session.id, true);

  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'SessionEnd', payload: {} });

  expect([ctx.session.state, ctx.session.lastMsg]).toStrictEqual(['exited', 'killed']);
});

test('it marks a session ended when the session-ended hook arrives with no kill', async () => {
  const ctx = await setupTest({ hooks: { SessionEnd: [{ kind: 'ended' }] } });

  ctx.harness.emitExit({ exitCode: 0 });
  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'SessionEnd', payload: {} });

  expect(ctx.session.lastMsg).toBe('session ended');
});

test('it announces a change that a hook makes only to the detail of a session that reports', async () => {
  const ctx = await setupTest({
    hooks: { PreToolUse: [{ kind: 'working', detail: 'Bash: ls' }] },
  });

  ctx.harness.emitData(report('state=working'));

  const before = ctx.emittedKinds.length;

  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'PreToolUse', payload: {} });

  expect([ctx.session.lastDetail, ctx.emittedKinds.slice(before)]).toStrictEqual([
    'Bash: ls',
    ['state'],
  ]);
});

test('it lets the hooks set the state again once a reporting terminal hands off to headless', async () => {
  const ctx = await setupTest({ hooks: { Notification: [{ kind: 'blocked' }] } });

  ctx.session.agentSessionID = toAgentSessionID('agent-session');

  ctx.harness.emitData(report('state=working'));
  ctx.manager.yankHeadless(ctx.session.id);
  ctx.manager.applyHook({ atcId: ctx.session.id, event: 'Notification', payload: {} });

  expect(ctx.session.state).toBe('blocked');
});

test('it keeps the child records on the session and announces each change', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report(`state=working:id=b5y9do8b7:title=${encode('sleep 30')}`));

  const announced = ctx.emittedKinds.length;

  ctx.harness.emitData(report(`state=working:id=b5y9do8b7:title=${encode('sleep 30')}`));

  expect([ctx.session.statusRecords, ctx.emittedKinds.length - announced]).toStrictEqual([
    [expect.objectContaining({ id: 'b5y9do8b7', state: 'working', title: 'sleep 30' })],
    0,
  ]);
});

test('it removes the child records from the session when a clear takes them', async () => {
  const ctx = await setupTest();

  ctx.harness.emitData(report('state=working:id=a/b'));
  ctx.harness.emitData(report('state=clear:id=a'));

  expect(ctx.session.statusRecords).toBeUndefined();
});
