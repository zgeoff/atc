import { expect, mock, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import type { HarnessAttachment, HarnessExit, LaunchTicket } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createFakeClock } from '@zgeoff/testing/clock';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildMockImpSessionRequest } from '../test-utils/build-mock-imp-session-request';
import { buildStubFailingAttachmentListener } from '../test-utils/build-stub-failing-attachment-listener';
import { buildStubLaunchAdmission } from '../test-utils/build-stub-launch-admission';
import { createStubHarnessGuest } from '../test-utils/create-stub-harness-guest';
import { createStubImpPort } from '../test-utils/create-stub-imp-port';
import { createImpHarness } from './create-imp-harness';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-imp-harness-');
  const port = createStubImpPort();

  return { directory: temporaryDirectory.path, port };
}

test('it reconnects after impd drops a send and resumes after the last byte it has', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  const attachments: HarnessAttachment[] = [];

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  harness.write('one\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:one');
  });

  const end = ctx.port.getEnd('imp-a', 's1');

  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(attachments.slice(1)).toStrictEqual(['reattaching', 'attached']);
  });

  harness.write('two\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:two');
  });

  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      wake: false,
      resumeFrom: { executionGeneration: ctx.port.getGeneration('imp-a', 's1'), offset: end },
    },
  ]);

  expect(attachments).toStrictEqual(['attached', 'reattaching', 'attached']);
  expect(exits).toBeEmpty();
});

test('it drops the bytes a resume repeats below its high-water offset', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const attachments: HarnessAttachment[] = [];

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.resumeOverlap = 4096;

  harness.write('one\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:one');
  });

  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(attachments.slice(1)).toStrictEqual(['reattaching', 'attached']);
  });

  harness.write('two\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:two');
  });

  expect(output.join('').split('GOT:one')).toHaveLength(2);
  expect(output.join('').split('UP:')).toHaveLength(2);
});

test('it does a fresh attach that clears the screen when the resume finds a gap', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  harness.write('later\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:later');
  });

  const end = ctx.port.getEnd('imp-a', 's1');

  ctx.port.startAnswerHold();
  ctx.port.stopConnection('imp-a', 's1', 1011);

  writeFileSync(guest.burstPath, 'go\n');

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1') - end).toBeGreaterThan(300_000);
  });

  ctx.port.stopAnswerHold();

  await waitFor(() => {
    expect(output.join('')).toInclude('BURST_DONE');
  });

  expect(
    ctx.port.sessionRequests.map((request) => [request.kind, 'resumeFrom' in request]),
  ).toStrictEqual([
    ['start', false],
    ['attach', true],
    ['attach', false],
  ]);

  expect(output.join('')).toInclude('\u001B[0m\u001B[H\u001B[2J');
  expect(exits).toBeEmpty();
});

test('it does a fresh attach when impd refuses its resume offset', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const attachments: HarnessAttachment[] = [];

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.setNextSessionFailure({ code: 'INVALID_RESUME', data: { end: 0, bufferStart: 0 } });
  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(attachments.slice(1)).toStrictEqual(['reattaching', 'reattaching', 'attached']);
  });

  harness.write('three\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:three');
  });

  expect(
    ctx.port.sessionRequests.map((request) => [request.kind, 'resumeFrom' in request]),
  ).toStrictEqual([
    ['start', false],
    ['attach', true],
    ['attach', false],
  ]);

  expect(output.join('')).toInclude('\u001B[0m\u001B[H\u001B[2J');
});

test('it takes the session back from another connection that takes it over', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  const other = ctx.port.openSession(
    buildMockImpSessionRequest({
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      wake: true,
    }),
    { onStarted: () => {}, onOutput: () => {} },
  );

  await expect(other.outcome).resolves.toMatchObject({ kind: 'detached', reason: 'taken_over' });

  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      wake: false,

      resumeFrom: {
        executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
        offset: ctx.port.getEnd('imp-a', 's1'),
      },
    },
  ]);
});

test('it carries input once it takes the session back from another connection', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  const other = ctx.port.openSession(
    buildMockImpSessionRequest({ kind: 'attach', name: 'imp-a', session: 's1', wake: true }),
    { onStarted: () => {}, onOutput: () => {} },
  );

  await other.outcome;

  harness.write('four\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:four');
  });
});

test('it ends a harness whose imp booted cold with the cause of the first boot after its own', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.bootImpCold('imp-a', 'watchdog');

  await waitFor(() => {
    expect(exits).toStrictEqual([
      { exitCode: 1, reason: 'ended', detail: 'imp rebooted (watchdog)' },
    ]);
  });
});

test('it ends a harness without a boot id as ended with the cause unknown', async () => {
  const ready = Promise.withResolvers<void>();
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      ready: ready.promise,
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  ctx.port.continuity = 'none';

  ready.resolve();

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.bootImpCold('imp-a', 'watchdog');

  await waitFor(() => {
    expect(exits).toStrictEqual([{ exitCode: 1, reason: 'ended', detail: 'ended, cause unknown' }]);
  });
});

test('it ends with the kept exit code of its own generation when impd no longer holds it', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.setNextSessionFailure({
    code: 'NO_SESSION',
    data: {
      bootId: ctx.port.getBootID('imp-a'),
      coldBoots: [],
      previous: {
        executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
        end: 10,
        exitCode: 7,
      },
    },
  });

  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(exits).toStrictEqual([{ exitCode: 7, reason: 'exited' }]);
  });
});

test('it ends with the kept exit code when the cold boots impd returns do not read', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.setNextMalformedSessionFailure('NO_SESSION', {
    bootId: ctx.port.getBootID('imp-a'),
    coldBoots: 'not a list',
    previous: {
      executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
      end: 10,
      exitCode: 7,
    },
  });

  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(exits).toStrictEqual([{ exitCode: 7, reason: 'exited' }]);
  });
});

test('it ends with the refusal message in the detail when impd refuses without a code', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.setNextSessionFailure({ code: null }, 'the sentinel refusal reason');
  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(exits).toStrictEqual([
      {
        exitCode: 1,
        reason: 'ended',
        detail: 'imp refused the session (error): the sentinel refusal reason',
      },
    ]);
  });
});

test('it redacts credential-shaped runs from a refusal message it shows', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.setNextSessionFailure(
    { code: null },
    'proxy rejected Bearer abcdefghijklmnopqrstuvwxyz0123456789 and key 0123456789abcdef0123456789abcdef',
  );

  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(exits).toStrictEqual([
      {
        exitCode: 1,
        reason: 'ended',
        detail:
          'imp refused the session (error): proxy rejected Bearer [redacted] and key [redacted]',
      },
    ]);
  });
});

test('it redacts short credentials in URL, header, and authorization shapes it shows', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.setNextSessionFailure(
    { code: null },
    'dial failed: https://alice:demo-pass@api.example.test/v1?api_key=demo-secret with x-api-key: demo-secret and Authorization: Basic ZGVtbzpwYXNz',
  );

  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(exits).toStrictEqual([
      {
        exitCode: 1,
        reason: 'ended',
        detail:
          'imp refused the session (error): dial failed: https://[redacted]@api.example.test/v1?api_key=[redacted] with x-api-key: [redacted] and Authorization: [redacted]',
      },
    ]);
  });
});

test('it never sends a resume offset to a session whose agent carries none', async () => {
  const ready = Promise.withResolvers<void>();
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      ready: ready.promise,
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const attachments: HarnessAttachment[] = [];

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  ctx.port.continuity = 'none';

  ready.resolve();

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(attachments.slice(1)).toStrictEqual(['reattaching', 'attached']);
  });

  harness.write('five\r');

  await waitFor(() => {
    expect(output.join('')).toInclude('GOT:five');
  });

  expect(ctx.port.sessionRequests).toSatisfyAll(
    (request: Readonly<Record<string, unknown>>) => !('resumeFrom' in request),
  );

  expect(output.join('')).toInclude('\u001B[0m\u001B[H\u001B[2J');
});

test('it reports a harness whose imp another owner put to sleep as suspended, without waking it', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.suspendWithForce('imp-a');

  await waitFor(() => {
    expect(exits).toStrictEqual([{ exitCode: 0, reason: 'suspended' }]);
  });

  expect<readonly unknown[]>(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      wake: false,

      resumeFrom: {
        executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
        offset: ctx.port.getEnd('imp-a', 's1'),
      },
    },
  ]);

  expect(ctx.port.findState('imp-a')).toBe('sleeping');
});

test('it confirms the exit of a killed harness once impd reports its process exited', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  harness.kill();

  const exited = await harness.waitForExit(5000);

  expect(exited).toBeTrue();
});

test('it reports no exit for a running harness whose wait runs out', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  const exited = await harness.waitForExit(0);

  expect(exited).toBeFalse();
});

test('it reports no exit for a harness whose imp went to sleep with the process inside', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  const waited = harness.waitForExit(5000);

  ctx.port.suspendWithForce('imp-a');

  const exited = await waited;

  expect(exited).toBeFalse();
});

test('it counts connections impd drops before they start, and ends once its reconnects run out', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.setSessionDrops(10, 1011);
  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(exits).toStrictEqual([
      { exitCode: 1, reason: 'ended', detail: 'imp connection closed (code 1011)' },
    ]);
  });

  expect(ctx.port.sessionRequests).toHaveLength(5);
});

test('it ends once its reconnects run out when a listener throws on every connection that starts', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  harness.onAttachment(buildStubFailingAttachmentListener('write EPIPE'));
  ctx.port.stopConnection('imp-a', 's1', 1011);

  await waitFor(() => {
    expect(exits).toStrictEqual([
      {
        exitCode: 1,
        reason: 'ended',
        detail: 'imp connection failed in the daemon (write EPIPE)',
      },
    ]);
  });

  expect(ctx.port.sessionRequests).toHaveLength(5);
});

test('it starts at the size a resize asked for while its host was still readying', async () => {
  const ready = Promise.withResolvers<void>();
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      ready: ready.promise,
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  harness.resize(100, 40);
  ready.resolve();

  await waitFor(() => {
    expect(output.join('')).toInclude('START:40 100');
  });

  expect(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 100,
      rows: 40,
    },
  ]);
});

test('it applies a resize that arrived before impd answered the start', async () => {
  const ready = Promise.withResolvers<void>();
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      ready: ready.promise,
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  ctx.port.startAnswerHold();
  ready.resolve();

  await waitFor(() => {
    expect(ctx.port.sessionRequests).toHaveLength(1);
  });

  harness.resize(100, 40);
  harness.write('size\n');
  ctx.port.stopAnswerHold();

  await waitFor(() => {
    expect(output.join('')).toInclude('SIZE:40 100');
  });
});

test('it reattaches at the size a resize asked for as its connection ended, with no keystroke', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const attachments: HarnessAttachment[] = [];

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  ctx.port.stopConnection('imp-a', 's1', 1006);
  harness.resize(120, 40);

  await waitFor(() => {
    expect(attachments).toStrictEqual(['attached', 'reattaching', 'attached']);
  });

  harness.write('size\n');

  await waitFor(() => {
    expect(output.join('')).toInclude('SIZE:40 120');
  });

  expect(ctx.port.sessionRequests.at(-1)).toMatchObject({ kind: 'attach', cols: 120, rows: 40 });
});

test('it settles its start once impd starts the process', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const output: string[] = [];

  harness.onData((data) => {
    output.push(data);
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  await harness.waitForStart();

  expect(exits).toStrictEqual([]);
});

test('it rejects its start as broker_not_ready and ends without running when impd finds the broker not ready', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      cwd: ctx.directory,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  const started = harness.waitForStart();

  await expect(started).rejects.toMatchObject({
    code: 'broker_not_ready',
    data: { imp: 'imp-b', detail: 'the imp holds no grant' },
  });

  expect(exits).toStrictEqual([
    { exitCode: 1, reason: 'ended', detail: 'imp broker not ready (the imp holds no grant)' },
  ]);

  expect(() => ctx.port.getEnd('imp-b', 's2')).toThrowWithMessage(
    Error,
    'no session s2 on imp imp-b',
  );
});

test('it sends no requirements on the attach that reconnects a harness whose start required the broker', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['imp-*'],
    grantable: ['glm'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'imp-b' });
  await ctx.port.createGrant('imp-b', 'glm');

  const attachments: HarnessAttachment[] = [];

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await harness.waitForStart();

  ctx.port.stopConnection('imp-b', 's2', 1011);

  await waitFor(() => {
    expect(attachments).toStrictEqual(['attached', 'reattaching', 'attached']);
  });

  expect(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    {
      kind: 'attach',
      name: 'imp-b',
      session: 's2',
      cols: 80,
      rows: 24,
      wake: false,
      resumeFrom: { executionGeneration: ctx.port.getGeneration('imp-b', 's2'), offset: 0 },
    },
  ]);
});

test('it starts a harness that drops CAP_SYS_ADMIN after its capability check times out once, sending the start again rather than an attach', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  ctx.port.setExecCheckFailures(1);

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      dropSysAdmin: true,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  await harness.waitForStart();

  expect(ctx.port.countFailedExecChecks()).toBe(1);
  expect(ctx.port.sessionRequests.map((request) => request.kind)).toStrictEqual(['start']);
  expect(ctx.port.findState('imp-b')).toBe('running');
});

test('it refuses a harness whose admission check throws as its connection opens, sending no exec', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      admit: buildStubLaunchAdmission(() => {
        throw new Error('the binder broke');
      }).admit,
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  const started = harness.waitForStart();

  await expect(started).rejects.toMatchObject({ code: 'internal' });

  expect(ctx.port.sessionRequests).toStrictEqual([]);
});

test('it sends the start of a harness whose admission check passes as its connection opens', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['imp-*'],
    grantable: ['glm'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'imp-b' });
  await ctx.port.createGrant('imp-b', 'glm');

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      admit: buildStubLaunchAdmission(() => null).admit,
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  await expect(harness.waitForStart()).resolves.toStrictEqual({ created: true });

  expect(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
  ]);
});

test('it refuses the attach that reconnects a brokered harness once its admission is blocked, sending no attach', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['imp-*'],
    grantable: ['glm'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'imp-b' });
  await ctx.port.createGrant('imp-b', 'glm');

  const kinds: string[] = [];

  const blocked = new AtcError(
    'auth_blocked',
    'the runtime auth of host s2 is revoked; nothing launches on it until a rebind',
    { host: 's2', state: 'revoked' },
  );

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      admit: (kind, send) => {
        kinds.push(kind);

        if (kind === 'attach') {
          return Promise.reject(blocked);
        }

        send({ check: () => null, release: () => {} });

        return Promise.resolve();
      },
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await harness.waitForStart();

  ctx.port.stopConnection('imp-b', 's2', 1011);

  await waitFor(() => {
    expect(exits).toHaveLength(1);
  });

  expect(kinds).toStrictEqual(['start', 'attach']);

  expect(exits).toStrictEqual([
    {
      exitCode: 1,
      reason: 'ended',
      detail:
        'launch refused (the runtime auth of host s2 is revoked; nothing launches on it until a rebind)',
    },
  ]);

  expect(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
  ]);
});

test('it closes the attach that reconnects a brokered harness unsent when a revoke refuses its ticket', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity({
    kind: 'token',
    name: 'atc-runtime',
    scope: 'manage',
    imps: ['imp-*'],
    grantable: ['glm'],
  });

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'imp-b' });
  await ctx.port.createGrant('imp-b', 'glm');

  const checks: (AtcError | null)[] = [
    null,
    new AtcError(
      'auth_blocked',
      'the runtime auth of host s2 is revoked; nothing launches on it until a rebind',
      { host: 's2', state: 'revoked' },
    ),
  ];

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
      admit: (_kind, send) => {
        send({ check: () => checks.shift() ?? null, release: () => {} });

        return Promise.resolve();
      },
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  const exits: HarnessExit[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  await harness.waitForStart();

  ctx.port.stopConnection('imp-b', 's2', 1011);

  await waitFor(() => {
    expect(exits).toHaveLength(1);
  });

  expect(exits).toStrictEqual([
    {
      exitCode: 1,
      reason: 'ended',
      detail:
        'launch refused (the runtime auth of host s2 is revoked; nothing launches on it until a rebind)',
    },
  ]);

  expect(ctx.port.sessionRequests).toStrictEqual([
    {
      kind: 'start',
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
  ]);
});

test('it releases the admission ticket of each connection that fails before it opens, unchecked', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  ctx.port.setUpgradeFailures(2);

  const check = mock(() => null);
  const admitted: LaunchTicket[] = [];

  const released = new Set<LaunchTicket>();

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [0],
      isSuspending: () => false,
      onDone: () => {},
      admit: (_kind, send) => {
        const ticket: LaunchTicket = {
          check,
          release: () => {
            released.add(ticket);
          },
        };

        admitted.push(ticket);

        send(ticket);

        return Promise.resolve();
      },
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  const started = harness.waitForStart();

  await expect(started).rejects.toMatchObject({
    code: 'host_unavailable',
    data: { provider: 'imp', problem: 'not_started' },
  });

  expect(admitted).toHaveLength(2);
  expect([...released]).toStrictEqual(admitted);
  expect(check).not.toHaveBeenCalled();
  expect(ctx.port.sessionRequests).toStrictEqual([]);
});

test('it releases the admission ticket of a connection whose opening throws, unchecked', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  ctx.port.setOpenFailures(1);

  const check = mock(() => null);
  const release = mock<() => void>();

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    }),
    {
      reconnectDelaysMs: [],
      isSuspending: () => false,
      onDone: () => {},
      admit: (_kind, send) => {
        send({ check, release });

        return Promise.resolve();
      },
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  const started = harness.waitForStart();

  await expect(started).rejects.toMatchObject({ code: 'internal' });

  expect(release).toHaveBeenCalledOnce();
  expect(check).not.toHaveBeenCalled();
  expect(ctx.port.sessionRequests).toStrictEqual([]);
});

test('it settles a start that impd answers by attaching to the running process as not created', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  const first = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    first.kill();
  });

  await first.waitForStart();

  first.detach();

  const second = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    second.kill();
  });

  await expect(second.waitForStart()).resolves.toStrictEqual({ created: false });
});

test('it tells its host the harness is done only after every exit listener has run', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  const order: string[] = [];

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sh', '-c', 'exit 3'],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {
        order.push('done');
      },
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  harness.onExit(() => {
    order.push('exit');
  });

  await waitFor(() => {
    expect(order).toStrictEqual(['exit', 'done']);
  });
});

test('it tells its host the harness is done once when the daemon lets go of it, with no exit', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-b' });

  const order: string[] = [];

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-b',
      session: 's2',
      argv: ['sleep', '30'],
      cwd: ctx.directory,
    }),
    {
      reconnectDelaysMs: [0, 0, 0],
      isSuspending: () => false,
      onDone: () => {
        order.push('done');
      },
    },
  );

  registerTestCleanup(() => {
    harness.kill();
  });

  harness.onExit(() => {
    order.push('exit');
  });

  await harness.waitForStart();

  harness.detach();
  harness.detach();

  expect(order).toStrictEqual(['done']);
});

test('it keeps reconnecting past its delays while impd is unreachable, and ends exactly when the reattach window closes', async () => {
  const ctx = setupTest();
  const clock = createFakeClock();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [10],
      steadyReconnectDelayMs: 30,
      reattachWindowMs: 100,
      clock,
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const exits: HarnessExit[] = [];
  const attachments: HarnessAttachment[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await waitFor(() => {
    expect(attachments).toStrictEqual(['attached']);
  });

  ctx.port.setUpgradeFailures(1000);
  ctx.port.stopConnection('imp-a', 's1', 1006);

  // The drop at 0 ms waits 10 ms; the refused attaches at 10, 40 and 70 ms wait 30 ms each, and
  // the last wait is cut to the 100 ms the window allows.
  for (const stepMs of [10, 30, 30]) {
    await waitFor(() => {
      expect(clock.countPending()).toBe(1);
    });

    clock.advance(stepMs);
  }

  await waitFor(() => {
    expect(clock.countPending()).toBe(1);
  });

  clock.advance(29);

  expect(exits).toBeEmpty();

  clock.advance(1);

  expect(exits).toStrictEqual([{ exitCode: 1, reason: 'ended', detail: 'imp unreachable' }]);
  expect(clock.delays).toStrictEqual([10, 30, 30, 30]);

  // The attaches at 10, 40 and 70 ms were refused; the timer that fires at 100 ms opens none.
  expect(ctx.port.countFailedUpgrades()).toBe(3);
});

test('it ends at the end of the reattach window when a single delay is longer than the window', async () => {
  const ctx = setupTest();
  const clock = createFakeClock();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [150],
      steadyReconnectDelayMs: 30,
      reattachWindowMs: 100,
      clock,
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const exits: HarnessExit[] = [];
  const attachments: HarnessAttachment[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await waitFor(() => {
    expect(attachments).toStrictEqual(['attached']);
  });

  ctx.port.stopConnection('imp-a', 's1', 1006);

  await waitFor(() => {
    expect(clock.countPending()).toBe(1);
  });

  clock.advance(99);

  expect(exits).toBeEmpty();

  clock.advance(1);

  expect(exits).toStrictEqual([
    { exitCode: 1, reason: 'ended', detail: 'imp connection closed (code 1006)' },
  ]);

  expect(attachments).toStrictEqual(['attached', 'reattaching']);
});

test('it gives a reconnect that succeeds a full new reattach window', async () => {
  const ctx = setupTest();
  const clock = createFakeClock();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const harness = createImpHarness(
    ctx.port,
    buildMockImpSessionRequest({
      name: 'imp-a',
      session: 's1',
      argv: [guest.path],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    }),
    {
      reconnectDelaysMs: [10],
      steadyReconnectDelayMs: 30,
      reattachWindowMs: 100,
      clock,
      isSuspending: () => false,
      onDone: () => {},
    },
  );

  registerTestCleanup(() => {
    harness.detach();
  });

  const exits: HarnessExit[] = [];
  const attachments: HarnessAttachment[] = [];

  harness.onExit((exit) => {
    exits.push(exit);
  });

  harness.onAttachment((attachment) => {
    attachments.push(attachment);
  });

  await waitFor(() => {
    expect(attachments).toStrictEqual(['attached']);
  });

  ctx.port.setUpgradeFailures(1);
  ctx.port.stopConnection('imp-a', 's1', 1006);

  await waitFor(() => {
    expect(clock.countPending()).toBe(1);
  });

  clock.advance(10);

  await waitFor(() => {
    expect(clock.countPending()).toBe(1);
  });

  clock.advance(30);

  await waitFor(() => {
    expect(attachments.at(-1)).toBe('attached');
  });

  ctx.port.setUpgradeFailures(1000);
  ctx.port.stopConnection('imp-a', 's1', 1006);

  for (const stepMs of [10, 30, 30]) {
    await waitFor(() => {
      expect(clock.countPending()).toBe(1);
    });

    clock.advance(stepMs);
  }

  await waitFor(() => {
    expect(clock.countPending()).toBe(1);
  });

  clock.advance(29);

  expect(exits).toBeEmpty();

  clock.advance(1);

  expect(exits).toHaveLength(1);
  expect(clock.delays).toStrictEqual([10, 30, 10, 30, 30, 30]);
});
