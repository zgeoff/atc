import { expect, onTestFinished, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { KEYS } from '@atc/core/test-utils/keys';
import { ignoreRejection } from '@zgeoff/std';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import invariant from 'tiny-invariant';
import type { ImpSessionStarted } from '../port/imp-port';
import { buildMockImpIdentity } from './build-mock-imp-identity';
import { createStubHarnessGuest } from './create-stub-harness-guest';
import { createStubImpPort } from './create-stub-imp-port';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-stub-imp-port-');
  const port = createStubImpPort();

  return { port, directory: temporaryDirectory.path };
}

test('it writes a read-only file under the imp’s folder and returns its path', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.readOnlyFilesDir = ctx.directory;

  const path = await ctx.port.writeReadOnlyFile('imp-a', 'notes/rota.json', '{"shift":"early"}');

  expect(path).toBe(join(ctx.directory, 'imp-a', 'notes', 'rota.json'));
  expect(readFileSync(path, 'utf8')).toBe('{"shift":"early"}');
  expect(statSync(path).mode & 0o777).toBe(0o444);
});

test('it replaces a read-only file written again', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.readOnlyFilesDir = ctx.directory;

  await ctx.port.writeReadOnlyFile('imp-a', 'notes/rota.json', '{"shift":"early"}');

  const path = await ctx.port.writeReadOnlyFile('imp-a', 'notes/rota.json', '{"shift":"late"}');

  expect(readFileSync(path, 'utf8')).toBe('{"shift":"late"}');
  expect(readdirSync(join(ctx.directory, 'imp-a', 'notes'))).toStrictEqual(['rota.json']);
});

test('it refuses a read-only file as AGENT_OUTDATED while it holds no folder for them', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  await expect(ctx.port.writeReadOnlyFile('imp-a', 'notes/rota.json', '{}')).rejects.toMatchObject({
    code: 'AGENT_OUTDATED',
  });
});

test('it refuses a read-only file for an imp it does not hold as NOT_FOUND', async () => {
  const ctx = setupTest();

  ctx.port.readOnlyFilesDir = ctx.directory;

  await expect(ctx.port.writeReadOnlyFile('imp-a', 'notes/rota.json', '{}')).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

test('it refuses to sleep a leased imp with the leases it shows and a count of the rest', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  ctx.port.acquireOtherLease('imp-a', 'token:other', 'build', 60);

  await expect(ctx.port.suspendImp('imp-a')).rejects.toMatchObject({
    code: 'LEASED',
    data: {
      leases: [{ owner: { label: 'atc-d1' } }],
      otherCount: 1,
    },
  });
});

test('it sleeps an imp once the caller released its own lease', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);
  await ctx.port.releaseLease('imp-a', 'atc-d1');
  await ctx.port.suspendImp('imp-a');

  expect(ctx.port.findState('imp-a')).toBe('sleeping');
});

test('it refuses a renewal of a lease a forced sleep ended', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  ctx.port.suspendWithForce('imp-a');

  await expect(ctx.port.renewLease('imp-a', 'atc-d1', 60)).rejects.toMatchObject({
    code: 'LEASE_NOT_HELD',
  });
});

test('it refuses a renewal of a lease that has expired', async () => {
  const clock = buildStubClock(Date.parse('2026-10-09T00:00:00.000Z'));
  const port = createStubImpPort('token:atc', clock.now);

  await port.createImp({ name: 'imp-a' });
  await port.acquireLease('imp-a', 'atc-d1', 60);

  clock.advance(60_000);

  await expect(port.renewLease('imp-a', 'atc-d1', 60)).rejects.toMatchObject({
    code: 'LEASE_NOT_HELD',
  });
});

test('it sleeps an imp whose leases have all expired', async () => {
  const clock = buildStubClock(Date.parse('2026-10-09T00:00:00.000Z'));
  const port = createStubImpPort('token:atc', clock.now);

  await port.createImp({ name: 'imp-a' });
  await port.acquireLease('imp-a', 'atc-d1', 60);

  port.acquireOtherLease('imp-a', 'token:other', 'build', 30);
  clock.advance(60_000);

  await port.suspendImp('imp-a');

  expect(port.findState('imp-a')).toBe('sleeping');
});

test('it leaves expired leases out of the view of an imp', async () => {
  const clock = buildStubClock(Date.parse('2026-10-09T00:00:00.000Z'));
  const port = createStubImpPort('token:atc', clock.now);

  await port.createImp({ name: 'imp-a' });
  await port.acquireLease('imp-a', 'atc-d1', 60);
  await port.acquireLease('imp-a', 'atc-d2', 120);

  port.acquireOtherLease('imp-a', 'token:other', 'build', 30);
  clock.advance(60_000);

  const view = await port.readImp('imp-a');

  expect(view).toStrictEqual({
    id: expect.toBeString(),
    name: 'imp-a',
    state: 'running',
    leases: [
      {
        name: 'imp-a',
        owner: { principal: 'token:atc', display: 'token:atc', label: 'atc-d2' },
        until: Date.parse('2026-10-09T00:02:00.000Z'),
      },
    ],
    otherLeaseCount: 0,
  });
});

test('it streams a started session with offsets and delivers its exit with the end', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const started: ImpSessionStarted[] = [];
  const chunks: Uint8Array[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['printf', 'hello'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  const outcome = await connection.outcome;

  expect(started).toStrictEqual([
    {
      created: true,
      output: {
        continuity: 'offsets',
        bootId: ctx.port.getBootID('imp-a'),
        executionGeneration: expect.toSatisfy((value: string) => /^[0-9a-f]{32}$/u.test(value)),
        bufferStart: 0,
        end: 0,
        offset: 0,
        prelude: 0,
        coldBoots: [
          { bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() },
        ],
      },
    },
  ]);

  expect(Buffer.concat(chunks).toString()).toBe('hello');
  expect(outcome).toStrictEqual({ kind: 'exit', code: 0, signal: null, offset: 5 });
});

test('it resumes a running generation from the exact offset asked for', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const first: ImpSessionStarted[] = [];

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'printf abcdef; sleep 30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        first.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(6);
  });

  opened.close();

  const output = first[0]?.output;

  invariant(output?.continuity === 'offsets', 'the start carried no offsets');

  const started: ImpSessionStarted[] = [];
  const chunks: Uint8Array[] = [];

  ctx.port.openSession(
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      resumeFrom: { executionGeneration: output.executionGeneration, offset: 4 },
      wake: false,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toBe('ef');
  });

  expect(started).toStrictEqual([
    {
      created: false,
      output: {
        continuity: 'offsets',
        bootId: output.bootId,
        executionGeneration: output.executionGeneration,
        bufferStart: 0,
        end: 6,
        offset: 4,
        prelude: 0,
        coldBoots: output.coldBoots,
        resume: { kind: 'exact' },
      },
    },
  ]);
});

test('it answers a resume below the ring with a gap and data from the ring start', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const first: ImpSessionStarted[] = [];

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', String.raw`head -c 300000 /dev/zero | tr '\0' x; sleep 30`],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        first.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(300_000);
  });

  opened.close();

  const output = first[0]?.output;

  invariant(output?.continuity === 'offsets', 'the start carried no offsets');

  const started: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      resumeFrom: { executionGeneration: output.executionGeneration, offset: 0 },
      wake: false,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(started).toHaveLength(1);
  });

  expect(started).toStrictEqual([
    {
      created: false,
      output: {
        continuity: 'offsets',
        bootId: output.bootId,
        executionGeneration: output.executionGeneration,
        bufferStart: 37_856,
        end: 300_000,
        offset: 37_856,
        prelude: 0,
        coldBoots: output.coldBoots,
        resume: { kind: 'gap', from: 0, to: 37_856 },
      },
    },
  ]);
});

test('it refuses a resume past the end with INVALID_RESUME', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const first: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        first.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(first).toHaveLength(1);
  });

  const output = first[0]?.output;

  invariant(output?.continuity === 'offsets', 'the start carried no offsets');

  const resumed = ctx.port.openSession(
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      resumeFrom: { executionGeneration: output.executionGeneration, offset: 99 },
      wake: false,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const ended = await resumed.outcome;

  expect(ended).toStrictEqual({
    kind: 'failed',
    code: 'INVALID_RESUME',
    message: expect.toBeString(),
    data: { end: 0, bufferStart: 0 },
  });
});

test('it answers an attach to a sleeping imp without wake with INVALID_STATE', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.suspendImp('imp-a');

  const attached = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: false },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const ended = await attached.outcome;

  expect(ended).toStrictEqual({
    kind: 'failed',
    code: 'INVALID_STATE',
    message: expect.toBeString(),
    data: {
      state: 'sleeping',
      allowed: ['running'],
      coldBoots: [{ bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() }],
    },
  });

  expect(ctx.port.findState('imp-a')).toBe('sleeping');
});

test('it answers an attach after a cold boot with NO_SESSION and the boot that ended it', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(0);
  });

  const startBoot = ctx.port.getBootID('imp-a');

  ctx.port.bootImpCold('imp-a', 'wake_fallback');

  const attached = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: false },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const ended = await attached.outcome;

  expect(ended).toStrictEqual({
    kind: 'failed',
    code: 'NO_SESSION',
    message: expect.toBeString(),
    data: {
      bootId: ctx.port.getBootID('imp-a'),
      coldBoots: [
        { bootId: ctx.port.getBootID('imp-a'), cause: 'wake_fallback', at: expect.toBeString() },
        { bootId: startBoot, cause: 'start', at: expect.toBeString() },
      ],
    },
  });
});

test('it keeps the last four cold boots, newest first', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  for (const cause of ['watchdog', 'restore', 'recovery', 'wake_fallback'] as const) {
    ctx.port.bootImpCold('imp-a', cause);
  }

  const started: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(started).toHaveLength(1);
  });

  expect(started).toStrictEqual([
    {
      created: true,
      output: {
        continuity: 'offsets',
        bootId: expect.toBeString(),
        executionGeneration: expect.toBeString(),
        bufferStart: 0,
        end: 0,
        offset: 0,
        prelude: 0,
        coldBoots: [
          { bootId: expect.toBeString(), cause: 'wake_fallback', at: expect.toBeString() },
          { bootId: expect.toBeString(), cause: 'recovery', at: expect.toBeString() },
          { bootId: expect.toBeString(), cause: 'restore', at: expect.toBeString() },
          { bootId: expect.toBeString(), cause: 'watchdog', at: expect.toBeString() },
        ],
      },
    },
  ]);
});

test('it replays without offsets and ignores a resume for an agent without continuity', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.continuity = 'none';

  const started: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      resumeFrom: { executionGeneration: 'f'.repeat(32), offset: 0 },
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(started).toStrictEqual([{ created: true, output: { continuity: 'none' } }]);
  });
});

test('it closes a connection with the close code a test drops it with', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(0);
  });

  ctx.port.stopConnection('imp-a', 's1', 1011);

  const ended = await opened.outcome;

  expect(ended).toStrictEqual({
    kind: 'closed',
    reason: 'code 1011',
    closeCode: 1011,
  });
});

test('it ends a process that ignores a hangup when the port kills it', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sh', '-c', `trap '' HUP; echo up; exec sleep 30`],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBeGreaterThan(0);
  });

  ctx.port.killProcess('imp-a', 's1');

  const ended = await opened.outcome;

  expect(ended).toStrictEqual({ kind: 'exit', code: 1, signal: null, offset: 4 });
});

test('it ends a connection whose output handler throws with a local error and keeps the process', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: [
        'bash',
        '-c',
        'echo $$ > "$1"; echo hi; exec sleep 30',
        'bash',
        join(ctx.directory, 'pid'),
      ],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: () => {
        throw new Error('write EPIPE');
      },
    },
  );

  const ended = await opened.outcome;

  const pid = Number(readFileSync(join(ctx.directory, 'pid'), 'utf8'));

  expect(ended).toStrictEqual({ kind: 'local_error', detail: 'write EPIPE' });
  expect(() => process.kill(pid, 0)).not.toThrow();
});

test('it detaches the earlier connection when a second one attaches', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(0);
  });

  ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const ended = await opened.outcome;

  expect(ended).toStrictEqual({
    kind: 'detached',
    reason: 'taken_over',
    offset: 0,
  });
});

test('it sizes the terminal of a running process to the attach that joins it', async () => {
  const ctx = setupTest();

  const guest = await createStubHarnessGuest(ctx.directory);

  await ctx.port.createImp({ name: 'imp-a' });

  const output: string[] = [];

  ctx.port.openSession(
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
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBeGreaterThan(0);
  });

  const attached = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 120, rows: 40, wake: false },
    {
      onStarted: () => {},
      onOutput: (data) => {
        output.push(new TextDecoder().decode(data));
      },
    },
  );

  await waitFor(() => {
    expect(output.join('')).toInclude('UP:');
  });

  attached.write(new TextEncoder().encode('size\n'));

  await waitFor(() => {
    expect(output.join('')).toInclude('SIZE:40 120');
  });
});

test('it relays each guest connection on a reverse forward to the daemon', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const received: string[] = [];
  const guestPath = join(ctx.directory, 'guest.sock');

  ctx.port.openReverseForward('imp-a', guestPath, (connection) => {
    connection.onData((data) => {
      received.push(Buffer.from(data).toString());
    });
  });

  const socket = await Bun.connect({ unix: guestPath, socket: { data() {} } });

  registerTestCleanup(() => {
    socket.end();
  });

  socket.write('report\n');

  await waitFor(() => {
    expect(received.join('')).toBe('report\n');
  });
});

test('it ends the input of a relayed connection once the guest ends its connection', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const seen: string[] = [];
  const guestPath = join(ctx.directory, 'guest.sock');

  ctx.port.openReverseForward('imp-a', guestPath, (connection) => {
    connection.onData((data) => {
      seen.push(Buffer.from(data).toString());
    });

    connection.onEnd(() => {
      seen.push('end');
    });
  });

  const socket = await Bun.connect({ unix: guestPath, socket: { data() {} } });

  socket.write('report\n');
  socket.end();

  await waitFor(() => {
    expect(seen).toStrictEqual(['report\n', 'end']);
  });
});

test('it writes every byte the daemon sends to the guest end of a relayed connection', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const guestPath = join(ctx.directory, 'guest.sock');

  const sent = new Uint8Array(4 * 1024 * 1024).fill(97);

  let received = 0;

  ctx.port.openReverseForward('imp-a', guestPath, (connection) => {
    ignoreRejection(connection.write(sent), 'the test reads the bytes from the other end');
  });

  const socket = await Bun.connect({
    unix: guestPath,
    socket: {
      data(_socket, buf) {
        received += buf.length;
      },
    },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  await waitFor(() => {
    expect(received).toBe(sent.length);
  });
});

test('it closes every guest connection on its forwards', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const guestPath = join(ctx.directory, 'guest.sock');
  let connections = 0;
  const closed = Promise.withResolvers<void>();

  ctx.port.openReverseForward('imp-a', guestPath, () => {
    connections += 1;
  });

  const socket = await Bun.connect({
    unix: guestPath,
    socket: {
      data() {},
      close() {
        closed.resolve();
      },
    },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  await waitFor(() => {
    expect(connections).toBe(1);
  });

  ctx.port.stopRelays();

  await expect(closed.promise).toResolve();
});

test('it ends every forward as closed with the code when its forwards stop', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const forward = ctx.port.openReverseForward('imp-a', join(ctx.directory, 'guest.sock'), () => {});

  ctx.port.stopForwards({ kind: 'closed', code: 1006, reason: '' });

  await expect(forward.ended).resolves.toStrictEqual({ kind: 'closed', code: 1006, reason: '' });
});

test('it ends every forward as lost when its forwards stop as lost', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const forward = ctx.port.openReverseForward('imp-a', join(ctx.directory, 'guest.sock'), () => {});

  ctx.port.stopForwards({ kind: 'lost' });

  await expect(forward.ended).resolves.toStrictEqual({ kind: 'lost' });
});

test('it removes the guest socket of every forward when its forwards stop', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const guestPath = join(ctx.directory, 'guest.sock');

  ctx.port.openReverseForward('imp-a', guestPath, () => {});
  ctx.port.stopForwards({ kind: 'closed', code: 1006, reason: '' });

  expect(existsSync(guestPath)).toBeFalse();
});

test('it ends a forward as stopped when the forward stops itself', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const forward = ctx.port.openReverseForward('imp-a', join(ctx.directory, 'guest.sock'), () => {});

  forward.stop();

  await expect(forward.ended).resolves.toStrictEqual({ kind: 'stopped' });
});

test('it keeps the first end of a forward that its forwards stop after it stopped itself', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const forward = ctx.port.openReverseForward('imp-a', join(ctx.directory, 'guest.sock'), () => {});

  forward.stop();
  ctx.port.stopForwards({ kind: 'closed', code: 1006, reason: '' });

  await expect(forward.ended).resolves.toStrictEqual({ kind: 'stopped' });
});

test('it keeps listening for the next guest connection after it closes every one', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const guestPath = join(ctx.directory, 'guest.sock');
  let connections = 0;
  const closed = Promise.withResolvers<void>();

  ctx.port.openReverseForward('imp-a', guestPath, () => {
    connections += 1;
  });

  const first = await Bun.connect({
    unix: guestPath,
    socket: {
      data() {},
      close() {
        closed.resolve();
      },
    },
  });

  registerTestCleanup(() => {
    first.end();
  });

  await waitFor(() => {
    expect(connections).toBe(1);
  });

  ctx.port.stopRelays();

  await closed.promise;

  const second = await Bun.connect({ unix: guestPath, socket: { data() {} } });

  registerTestCleanup(() => {
    second.end();
  });

  await waitFor(() => {
    expect(connections).toBe(2);
  });
});

test('it closes each new guest connection without relaying it while relays are refused', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const guestPath = join(ctx.directory, 'guest.sock');
  let connections = 0;
  const closed = Promise.withResolvers<void>();

  ctx.port.openReverseForward('imp-a', guestPath, () => {
    connections += 1;
  });

  ctx.port.startRelayRefusal();

  const socket = await Bun.connect({
    unix: guestPath,
    socket: {
      data() {},
      close() {
        closed.resolve();
      },
    },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  await closed.promise;

  expect(connections).toBe(0);
});

test('it relays guest connections again once the refusal stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const guestPath = join(ctx.directory, 'guest.sock');
  let connections = 0;

  ctx.port.openReverseForward('imp-a', guestPath, () => {
    connections += 1;
  });

  ctx.port.startRelayRefusal();

  const refusedClosed = Promise.withResolvers<void>();

  const refused = await Bun.connect({
    unix: guestPath,
    socket: {
      data() {},
      close() {
        refusedClosed.resolve();
      },
    },
  });

  registerTestCleanup(() => {
    refused.end();
  });

  await refusedClosed.promise;

  const relayedWhileRefused = connections;

  ctx.port.stopRelayRefusal();

  const socket = await Bun.connect({ unix: guestPath, socket: { data() {} } });

  registerTestCleanup(() => {
    socket.end();
  });

  await waitFor(() => {
    expect(connections).toBe(1);
  });

  expect(relayedWhileRefused).toBe(0);
  expect(connections).toBe(1);
});

test('it drops what a guest writes while guest bytes are dropped', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const received: string[] = [];
  const guestPath = join(ctx.directory, 'guest.sock');

  ctx.port.openReverseForward('imp-a', guestPath, (connection) => {
    connection.onData((data) => {
      received.push(Buffer.from(data).toString());
    });
  });

  ctx.port.startGuestByteDrop();

  const socket = await Bun.connect({ unix: guestPath, socket: { data() {} } });

  registerTestCleanup(() => {
    socket.end();
  });

  socket.write('lost\n');

  await waitFor(() => {
    expect(ctx.port.countDroppedGuestBytes()).toBe(5);
  });

  expect(received).toStrictEqual([]);
});

test('it relays what a guest writes once the drop stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const received: string[] = [];
  const guestPath = join(ctx.directory, 'guest.sock');

  ctx.port.openReverseForward('imp-a', guestPath, (connection) => {
    connection.onData((data) => {
      received.push(Buffer.from(data).toString());
    });
  });

  ctx.port.startGuestByteDrop();

  const socket = await Bun.connect({ unix: guestPath, socket: { data() {} } });

  registerTestCleanup(() => {
    socket.end();
  });

  socket.write('lost\n');

  await waitFor(() => {
    expect(ctx.port.countDroppedGuestBytes()).toBe(5);
  });

  const receivedWhileDropped = received.join('');

  ctx.port.stopGuestByteDrop();
  socket.write('kept\n');

  await waitFor(() => {
    expect(received.join('')).toBe('kept\n');
  });

  expect(receivedWhileDropped).toBe('');
  expect(ctx.port.countDroppedGuestBytes()).toBe(5);
  expect(received.join('')).toBe('kept\n');
});

test('it still writes what the daemon sends to the guest while guest bytes are dropped', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const guestPath = join(ctx.directory, 'guest.sock');
  const received: string[] = [];

  ctx.port.openReverseForward('imp-a', guestPath, (connection) => {
    ignoreRejection(
      connection.write(new TextEncoder().encode('to guest\n')),
      'the test reads the bytes from the other end',
    );
  });

  ctx.port.startGuestByteDrop();

  const socket = await Bun.connect({
    unix: guestPath,
    socket: {
      data(_socket, buf) {
        received.push(buf.toString());
      },
    },
  });

  registerTestCleanup(() => {
    socket.end();
  });

  await waitFor(() => {
    expect(received.join('')).toBe('to guest\n');
  });
});

test('it runs a command in a running imp with the input it is given', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const result = await ctx.port.runCommand('imp-a', {
    argv: ['cat'],
    stdin: new TextEncoder().encode('piped'),
  });

  expect({ ...result, stdout: Buffer.from(result.stdout).toString() }).toStrictEqual({
    code: 0,
    stdout: 'piped',
    stderr: new Uint8Array(0),
  });
});

test('it runs a command with the guest home as HOME once the test gives one', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setHomeDir(ctx.directory);

  const result = await ctx.port.runCommand('imp-a', {
    argv: ['sh', '-c', 'cd && pwd'],
    cwd: '/',
  });

  expect(Buffer.from(result.stdout).toString()).toBe(`${ctx.directory}\n`);
});

test("it runs a command with the test's own HOME while the test gives no guest home", async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const result = await ctx.port.runCommand('imp-a', {
    argv: ['/bin/sh', '-c', 'printf %s "$HOME"'],
  });

  expect({
    code: result.code,
    stdout: Buffer.from(result.stdout).toString(),
    stderr: Buffer.from(result.stderr).toString(),
  }).toStrictEqual({ code: 0, stdout: String(process.env['HOME']), stderr: '' });
});

test('it runs a command in an absolute working directory as it stands, so a `..` after a symlink leaves its target', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  mkdirSync(join(ctx.directory, 'far', 'nested'), { recursive: true });
  symlinkSync(join(ctx.directory, 'far', 'nested'), join(ctx.directory, 'link'));

  const result = await ctx.port.runCommand('imp-a', {
    argv: ['pwd', '-P'],
    cwd: `${ctx.directory}/link/..`,
  });

  expect(Buffer.from(result.stdout).toString()).toBe(
    `${join(realpathSync(ctx.directory), 'far')}\n`,
  );
});

test('it runs a command in a relative working directory from the root with no lexical folding', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  mkdirSync(join(ctx.directory, 'far', 'nested'), { recursive: true });
  symlinkSync(join(ctx.directory, 'far', 'nested'), join(ctx.directory, 'link'));

  const result = await ctx.port.runCommand('imp-a', {
    argv: ['pwd', '-P'],
    cwd: `${relative('/', ctx.directory)}/link/..`,
  });

  expect(Buffer.from(result.stdout).toString()).toBe(
    `${join(realpathSync(ctx.directory), 'far')}\n`,
  );
});

test('it runs a command with the PATH the test gives in place of the guest one', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setGuestPath(ctx.directory);

  const result = await ctx.port.runCommand('imp-a', {
    argv: ['/bin/sh', '-c', 'printf %s "$PATH"'],
  });

  expect(Buffer.from(result.stdout).toString()).toBe(ctx.directory);
});

test('it ends the output and exit of a command that runs while a session PTY opens in its imp', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const go = join(ctx.directory, 'go');

  const result = ctx.port.runCommand('imp-a', {
    argv: [
      'sh',
      '-c',
      'while [ ! -e "$1" ]; do sleep 0.01; done; echo out; echo err >&2',
      'sh',
      go,
    ],
  });

  const started = Promise.withResolvers<void>();

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {
        started.resolve();
      },
      onOutput: () => {},
    },
  );

  await started.promise;

  writeFileSync(go, '');

  const ran = await result;

  expect({
    code: ran.code,
    stdout: Buffer.from(ran.stdout).toString(),
    stderr: Buffer.from(ran.stderr).toString(),
  }).toStrictEqual({ code: 0, stdout: 'out\n', stderr: 'err\n' });
});

test('it holds a matching command and gives the held argv on entry', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const hold = ctx.port.startCommandHold('echo held');

  ignoreRejection(
    ctx.port.runCommand('imp-a', { argv: ['sh', '-c', 'echo held'] }),
    'the test checks only that the command is held',
  );

  const held = await hold.entered;

  expect(held).toBe('sh -c echo held');
});

test('it runs a held command once its hold stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const hold = ctx.port.startCommandHold('echo held');
  const result = ctx.port.runCommand('imp-a', { argv: ['sh', '-c', 'echo held'] });

  await hold.entered;

  hold.stop();

  const ran = await result;

  expect(Buffer.from(ran.stdout).toString()).toBe('held\n');
});

test('it keeps a held command waiting until its hold stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const marker = join(ctx.directory, 'held-ran');
  const hold = ctx.port.startCommandHold('held-ran');
  const result = ctx.port.runCommand('imp-a', { argv: ['touch', marker] });

  await hold.entered;

  // An unheld command runs to its end across many turns of the event loop,
  // so a hold that let its command go would have counted it out by then.
  await ctx.port.runCommand('imp-a', { argv: ['sh', '-c', 'true'] });

  expect(ctx.port.countHeldCommands()).toBe(1);
  expect(Bun.peek.status(result)).toBe('pending');
  expect(existsSync(marker)).toBe(false);
});

test('it counts no held command once the command hold stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const hold = ctx.port.startCommandHold('echo held');
  const result = ctx.port.runCommand('imp-a', { argv: ['sh', '-c', 'echo held'] });

  await hold.entered;

  hold.stop();

  await result;

  expect(ctx.port.countHeldCommands()).toBe(0);
});

test('it runs every held command once the active hold stops from the port', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const hold = ctx.port.startCommandHold('echo held');
  const result = ctx.port.runCommand('imp-a', { argv: ['sh', '-c', 'echo held'] });

  await hold.entered;

  ctx.port.stopCommandHold();

  const ran = await result;

  expect(Buffer.from(ran.stdout).toString()).toBe('held\n');
});

test('it ends a held command as killed without running it once the port stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const marker = join(ctx.directory, 'held-ran');
  const hold = ctx.port.startCommandHold('held-ran');
  const result = ctx.port.runCommand('imp-a', { argv: ['touch', marker] });

  await hold.entered;

  await ctx.port.stop();

  const ran = await result;

  expect(ran.code).toBe(137);
  expect(existsSync(marker)).toBeFalse();
});

test('it kills a running command once the port stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const marker = join(ctx.directory, 'started');

  const result = ctx.port.runCommand('imp-a', {
    argv: ['sh', '-c', 'touch "$1"; exec sleep 30', 'sh', marker],
  });

  await waitFor(() => {
    expect(existsSync(marker)).toBeTrue();
  });

  await ctx.port.stop();

  const ran = await result;

  expect(ran.code).toBe(137);
});

test('it reports a command that exited while a child it left holds its output open when the port stops', async () => {
  const temporaryDirectory = createTempDir('atc-stub-imp-port-');
  const reported: string[] = [];

  const port = createStubImpPort('token:atc', Date.now, (line) => {
    reported.push(line);
  });

  await port.createImp({ name: 'imp-a' });

  const marker = join(temporaryDirectory.path, 'pids');

  ignoreRejection(
    port.runCommand('imp-a', {
      argv: ['sh', '-c', 'sleep 30 & echo "$$" > "$1"', 'sh', marker],
    }),
    'the test stops the port while the command runs',
  );

  const shell = await waitFor(() => {
    const pid = Number(readFileSync(marker, 'utf8').trim());

    invariant(pid > 0);

    return pid;
  });

  // A shell the port has reaped is gone from the process table, so the port
  // has seen its exit.
  await waitFor(() => {
    expect(() => process.kill(shell, 0)).toThrow();
  });

  await port.stop();

  expect(reported).toStrictEqual([
    `the stub imp port stopped while a guest command still ran: sh -c sleep 30 & echo "$$" > "$1" sh ${marker}; it waited for stdout, stderr`,
  ]);
});

test('it ends a command whose child holds its output open once the port stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const marker = join(ctx.directory, 'pids');

  const result = ctx.port.runCommand('imp-a', {
    argv: ['sh', '-c', 'sleep 30 & echo "$$ $!" > "$1"', 'sh', marker],
  });

  const child = await waitFor(() => {
    const pid = Number(readFileSync(marker, 'utf8').trim().split(' ')[1]);

    invariant(pid > 0);

    return pid;
  });

  await ctx.port.stop();

  await expect(result).toResolve();

  // A killed process closes its output before it finishes exiting, so the
  // run can settle a moment before the child is gone.
  await waitFor(
    () => {
      expect(() => process.kill(child, 0)).toThrow();
    },
    { timeoutMs: 2000 },
  );
});

test('it reports nothing for a running command the port stop cuts short', async () => {
  const temporaryDirectory = createTempDir('atc-stub-imp-port-');
  const reported: string[] = [];

  const port = createStubImpPort('token:atc', Date.now, (line) => {
    reported.push(line);
  });

  await port.createImp({ name: 'imp-a' });

  const marker = join(temporaryDirectory.path, 'started');

  ignoreRejection(
    port.runCommand('imp-a', {
      argv: ['sh', '-c', 'touch "$1"; exec sleep 30', 'sh', marker],
    }),
    'the test stops the port while the command runs',
  );

  await waitFor(() => {
    expect(existsSync(marker)).toBeTrue();
  });

  await port.stop();

  expect(reported).toStrictEqual([]);
});

test('it runs a command whose argv does not hold the held text at once', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startCommandHold('tar -x');

  const ran = await ctx.port.runCommand('imp-a', { argv: ['echo', 'free'] });

  expect(Buffer.from(ran.stdout).toString()).toBe('free\n');
});

test('it refuses a second command hold while one is active', () => {
  const ctx = setupTest();

  ctx.port.startCommandHold('tar -x');

  expect(() => ctx.port.startCommandHold('pwd -P')).toThrowWithMessage(
    Error,
    'a hold on tar -x is still active',
  );
});

test('it keeps a newer command hold active when an earlier hold stops again', () => {
  const ctx = setupTest();
  const earlier = ctx.port.startCommandHold('tar -x');

  earlier.stop();
  ctx.port.startCommandHold('pwd -P');
  earlier.stop();

  expect(() => ctx.port.startCommandHold('mkdir')).toThrowWithMessage(
    Error,
    'a hold on pwd -P is still active',
  );
});

test('it gives each imp made under a name a new id', async () => {
  const ctx = setupTest();

  const first = await ctx.port.createImp({ name: 'imp-a' });

  await ctx.port.destroyImp('imp-a');

  const second = await ctx.port.createImp({ name: 'imp-a' });

  expect(second.id).not.toBe(first.id);
});

test('it reads the imp made last under a name', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.destroyImp('imp-a');

  const second = await ctx.port.createImp({ name: 'imp-a' });
  const view = await ctx.port.readImp('imp-a');

  expect(view).toStrictEqual({
    id: second.id,
    name: 'imp-a',
    state: 'running',
    leases: [],
    otherLeaseCount: 0,
  });
});

test('it passes the version check as impd 9.0.0-rc.9 until the test sets a version', async () => {
  const ctx = setupTest();

  await expect(ctx.port.verifyVersion()).toResolve();
});

test('it refuses the version check of the outdated version a test set', async () => {
  const ctx = setupTest();

  ctx.port.version = '2.1.0';

  await expect(ctx.port.verifyVersion()).rejects.toMatchObject({
    code: 'IMPD_OUTDATED',
    message: 'impd 2.1.0 is older than 9.0.0-rc.9, the oldest impd this atc supports',
  });
});

test('it declares /tmp as the guest scratch folder, as impd does, until the test sets one', async () => {
  const ctx = setupTest();

  const scratchDir = await ctx.port.readGuestScratchDir();

  expect(scratchDir).toBe('/tmp');
});

test('it reads the guest scratch folder a test set', async () => {
  const ctx = setupTest();

  ctx.port.scratchDir = '/var/lib/orchard-scratch';

  const scratchDir = await ctx.port.readGuestScratchDir();

  expect(scratchDir).toBe('/var/lib/orchard-scratch');
});

test('it refuses the guest scratch folder as outdated once the test sets none', async () => {
  const ctx = setupTest();

  ctx.port.scratchDir = null;

  await expect(ctx.port.readGuestScratchDir()).rejects.toMatchObject({
    code: 'IMPD_OUTDATED',
    message:
      "impd 9.0.0-rc.9 declares no guest scratch folder; upgrade impd, or set the target's guestDir",
  });
});

test('it answers tokens.whoami with the identity a test set', async () => {
  const ctx = setupTest();
  const set = buildMockImpIdentity({ grantable: ['glm'] });

  ctx.port.setIdentity(set);

  const identity = await ctx.port.readIdentity();

  expect(identity).toStrictEqual(set);
  expect(ctx.port.calls).toStrictEqual(['tokens.whoami']);
});

test('it grants a secret to an imp within the patterns once however often it is granted', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');
  await ctx.port.createGrant('atc-s1', 'glm');

  const grants = await ctx.port.readGrants('atc-s1');

  expect(grants).toStrictEqual(['glm']);
});

test('it lists each secret with the imps it is granted to, and any kind but oauth as static', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  const secrets = await ctx.port.readSecrets();

  expect(secrets).toStrictEqual([
    {
      name: 'glm',
      kind: 'static',
      rules: [{ host: 'api.z.ai', header: 'authorization', scheme: 'bearer' }],
      imps: ['atc-s1'],
    },
  ]);
});

test('it lists the sign-in state of an oauth secret', async () => {
  const ctx = setupTest();

  ctx.port.createSecret(
    'claude',
    'oauth',
    [{ host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' }],
    { status: 'ready', idClaims: null },
  );

  const secrets = await ctx.port.readSecrets();

  expect(secrets).toStrictEqual([
    {
      name: 'claude',
      kind: 'oauth',
      rules: [{ host: 'api.anthropic.com', header: 'authorization', scheme: 'bearer' }],
      imps: [],
      oauth: { status: 'ready', idClaims: null },
    },
  ]);
});

test('it records each grant call it receives in order', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');
  await ctx.port.readGrants('atc-s1');
  await ctx.port.readSecrets();

  expect(ctx.port.calls).toStrictEqual([
    'imps.create atc-s1',
    'grants.add atc-s1 glm',
    'grants.listNames atc-s1',
    'secrets.list',
  ]);
});

test('it refuses a grant of a secret the token may not grant', async () => {
  const ctx = setupTest();

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });

  await expect(ctx.port.createGrant('atc-s1', 'glm')).rejects.toMatchObject({
    code: 'FORBIDDEN',
    data: { reason: 'not_grantable' },
  });
});

test('it refuses a grant to an imp outside the token patterns', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ imps: ['atc-*'], grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'imp-a' });

  await expect(ctx.port.createGrant('imp-a', 'glm')).rejects.toMatchObject({
    code: 'FORBIDDEN',
    data: { reason: 'imp_out_of_scope' },
  });
});

test('it refuses a grant from a token without the manage scope', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ scope: 'read', grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });

  await expect(ctx.port.createGrant('atc-s1', 'glm')).rejects.toMatchObject({
    code: 'FORBIDDEN',
    data: { reason: 'scope' },
  });
});

test('it refuses a grant of a secret impd does not hold', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  await ctx.port.createImp({ name: 'atc-s1' });

  await expect(ctx.port.createGrant('atc-s1', 'glm')).rejects.toMatchObject({
    code: 'NOT_FOUND',
    data: { kind: 'secret', name: 'glm' },
  });
});

test('it refuses a second secret for a host another grant covers', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm', 'glm-b'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  ctx.port.createSecret('glm-b', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  await expect(ctx.port.createGrant('atc-s1', 'glm-b')).rejects.toMatchObject({
    code: 'CONFLICT',
    data: { kind: 'grant', name: 'atc-s1/glm' },
  });
});

test('it revokes a held grant', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  const removed = await ctx.port.removeGrant('atc-s1', 'glm');

  expect(removed).toBeTrue();
});

test('it reports a revoke of a grant already revoked as nothing removed', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');
  await ctx.port.removeGrant('atc-s1', 'glm');

  const removed = await ctx.port.removeGrant('atc-s1', 'glm');

  expect(removed).toBeFalse();
});

test('it lists no grant of a revoked secret', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');
  await ctx.port.removeGrant('atc-s1', 'glm');

  const grants = await ctx.port.readGrants('atc-s1');

  expect(grants).toStrictEqual([]);
});

test('it fails every grant removal with the code it is given while removals fail', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  ctx.port.setGrantRemovalFailure('SERVICE_UNAVAILABLE');

  await expect(ctx.port.removeGrant('atc-s1', 'glm')).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'impd did not remove the grant',
  });
});

test('it removes grants again once the removal failure is cleared', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  ctx.port.setGrantRemovalFailure('SERVICE_UNAVAILABLE');

  const failedRemoval = ctx.port.removeGrant('atc-s1', 'glm');

  await Promise.allSettled([failedRemoval]);

  ctx.port.setGrantRemovalFailure(null);

  const removed = await ctx.port.removeGrant('atc-s1', 'glm');

  await expect(failedRemoval).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'impd did not remove the grant',
  });

  expect(removed).toBeTrue();
});

test('it drops every grant of a rebound secret', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  ctx.port.updateSecret('glm', [{ host: 'api.z.ai', header: 'x-api-key', scheme: 'raw' }]);

  const grants = await ctx.port.readGrants('atc-s1');

  expect(grants).toStrictEqual([]);
});

test('it stops the token granting a rebound secret', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });

  ctx.port.updateSecret('glm', [{ host: 'api.z.ai', header: 'x-api-key', scheme: 'raw' }]);

  await expect(ctx.port.createGrant('atc-s1', 'glm')).rejects.toMatchObject({
    code: 'FORBIDDEN',
    data: { reason: 'not_grantable' },
  });
});

test('it lets the token grant a rebound secret again once its identity is set anew', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });

  ctx.port.updateSecret('glm', [{ host: 'api.z.ai', header: 'x-api-key', scheme: 'raw' }]);
  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  await ctx.port.createGrant('atc-s1', 'glm');

  const grants = await ctx.port.readGrants('atc-s1');

  expect(grants).toStrictEqual(['glm']);
});

test('it refuses to rebind a secret impd does not hold', () => {
  const ctx = setupTest();

  expect(() => {
    ctx.port.updateSecret('glm', [{ host: 'api.z.ai', header: 'x-api-key', scheme: 'raw' }]);
  }).toThrowWithMessage(Error, 'no secret glm');
});

test('it drops every grant of a removed secret', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  ctx.port.removeSecret('glm');

  const grants = await ctx.port.readGrants('atc-s1');

  expect(grants).toStrictEqual([]);
});

test('it stops the token granting a secret made again under a removed name', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });

  ctx.port.removeSecret('glm');

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await expect(ctx.port.createGrant('atc-s1', 'glm')).rejects.toMatchObject({
    code: 'FORBIDDEN',
    data: { reason: 'not_grantable' },
  });
});

test('it drops the grants of a destroyed imp', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');
  await ctx.port.destroyImp('atc-s1');
  await ctx.port.createImp({ name: 'atc-s1' });

  const grants = await ctx.port.readGrants('atc-s1');

  expect(grants).toStrictEqual([]);
});

test('it refuses a start that requires the broker on an imp without a grant and runs nothing', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'atc-s1' });

  const started: ImpSessionStarted[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['touch', join(ctx.directory, 'ran')],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  const outcome = await connection.outcome;
  const ran = await Bun.file(join(ctx.directory, 'ran')).exists();

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: 'PRECONDITION_FAILED',
    message: 'the broker is not ready in imp atc-s1',
    data: { reason: 'broker_not_ready', detail: 'the imp holds no grant' },
  });

  expect(started).toStrictEqual([]);
  expect(ran).toBe(false);
});

test('it refuses a start that requires the broker while the broker fails, though the imp holds a grant', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  ctx.port.startBrokerFailure();

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['touch', join(ctx.directory, 'ran')],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;
  const ran = await Bun.file(join(ctx.directory, 'ran')).exists();

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: 'PRECONDITION_FAILED',
    message: 'the broker is not ready in imp atc-s1',
    data: { reason: 'broker_not_ready', detail: 'the broker CA did not install' },
  });

  expect(ran).toBe(false);
});

test('it runs a start that requires the broker on an imp with a grant and a working broker', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['printf', 'ran'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({ kind: 'exit', code: 0, signal: null, offset: 3 });
});

test('it runs a start that requires nothing while the broker fails', async () => {
  const ctx = setupTest();
  let output = '';

  await ctx.port.createImp({ name: 'atc-s1' });

  ctx.port.startBrokerFailure();

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['sh', '-c', 'stty -echo; printf ran; read _'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (data) => {
        output += new TextDecoder().decode(data);
      },
    },
  );

  // The command exits only after the test has read its output, so no byte races the exit.
  await waitFor(() => {
    expect(output).toBe('ran');
  });

  connection.write(new TextEncoder().encode('\n'));

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({ kind: 'exit', code: 0, signal: null, offset: 3 });
});

test('it refuses a start that requires the broker and sets a broker variable, with the variable as the detail', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['touch', join(ctx.directory, 'ran')],
      env: { HTTPS_PROXY: 'http://proxy.example:3128' },
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;
  const ran = await Bun.file(join(ctx.directory, 'ran')).exists();

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: 'PRECONDITION_FAILED',
    message: 'the broker is not ready in imp atc-s1',
    data: { reason: 'broker_not_ready', detail: 'HTTPS_PROXY' },
  });

  expect(ran).toBe(false);
});

test('it lets a start that requires the broker join a session that started with it required', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  const first = Promise.withResolvers<void>();

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    {
      onStarted: () => {
        first.resolve();
      },
      onOutput: () => {},
    },
  );

  await first.promise;

  const joined: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    {
      onStarted: (started) => {
        joined.push(started);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(joined).toHaveLength(1);
  });

  expect(joined).toStrictEqual([
    {
      created: false,
      output: {
        continuity: 'offsets',
        bootId: ctx.port.getBootID('atc-s1'),
        executionGeneration: ctx.port.getGeneration('atc-s1', 's1'),
        bufferStart: 0,
        end: 0,
        offset: 0,
        prelude: 0,
        coldBoots: [
          { bootId: ctx.port.getBootID('atc-s1'), cause: 'start', at: expect.toBeString() },
        ],
      },
    },
  ]);
});

test('it refuses a start that requires the broker and would join a session that started without it required', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  const first = Promise.withResolvers<void>();

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {
        first.resolve();
      },
      onOutput: () => {},
    },
  );

  await first.promise;

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: 'PRECONDITION_FAILED',
    message: 'the broker is not ready in imp atc-s1',
    data: {
      reason: 'broker_not_ready',
      detail: 'the session did not start with the broker required',
    },
  });
});

test('it refuses a lease whose time to live is under ten seconds', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  await expect(ctx.port.acquireLease('imp-a', 'atc-d1', 9)).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
});

test('it refuses a lease on an imp it does not hold with NOT_FOUND', async () => {
  const ctx = setupTest();

  await expect(ctx.port.acquireLease('imp-a', 'atc-d1', 60)).rejects.toMatchObject({
    code: 'NOT_FOUND',
    data: { kind: 'imp', name: 'imp-a' },
  });
});

test('it wakes a sleeping imp that a lease is acquired on', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.suspendImp('imp-a');
  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  expect(ctx.port.findState('imp-a')).toBe('running');
});

test('it renews a lease the caller holds for the new time to live', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  const renewed = await ctx.port.renewLease('imp-a', 'atc-d1', 600);

  expect(renewed).toStrictEqual({
    name: 'imp-a',
    owner: { principal: 'token:atc', display: 'token:atc', label: 'atc-d1' },
    until: expect.toBeWithin(Date.now() + 590_000, Date.now() + 601_000),
  });
});

test('it refuses to create an imp under a name it already holds with CONFLICT', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  await expect(ctx.port.createImp({ name: 'imp-a' })).rejects.toMatchObject({
    code: 'CONFLICT',
    data: { kind: 'imp', name: 'imp-a' },
  });
});

test('it reads no imp under a name it does not hold', async () => {
  const ctx = setupTest();

  const view = await ctx.port.readImp('imp-a');

  expect(view).toBeNull();
});

test('it reads no state for an imp it does not hold', () => {
  const ctx = setupTest();

  expect(ctx.port.findState('imp-a')).toBeNull();
});

test('it collects the names of the imps it holds', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.createImp({ name: 'imp-b' });

  expect(ctx.port.collectImpNames()).toStrictEqual(['imp-a', 'imp-b']);
});

test('it fails a lease acquisition with the code it is given once the skipped ones go through', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setAcquireFailure(1, 'SERVICE_UNAVAILABLE');

  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  await expect(ctx.port.acquireLease('imp-a', 'atc-d2', 60)).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'impd refused the lease (SERVICE_UNAVAILABLE)',
  });
});

test('it lets lease acquisitions through again after the one failure', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setAcquireFailure(0, 'SERVICE_UNAVAILABLE');

  const failedAcquire = ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  await Promise.allSettled([failedAcquire]);

  const lease = await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  await expect(failedAcquire).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'impd refused the lease (SERVICE_UNAVAILABLE)',
  });

  expect(lease.owner.label).toBe('atc-d1');
});

test('it calls a lease acquire listener in the turn of the acquisition, before it settles', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const heard: string[] = [];

  ctx.port.subscribeToLeaseAcquires((name, label) => {
    heard.push(`${name} ${label}`);
  });

  const acquiring = ctx.port.acquireLease('imp-a', 'atc-d1', 60);
  const heardInTurn = [...heard];

  await acquiring;

  expect(heardInTurn).toStrictEqual(['imp-a atc-d1']);
});

test('it calls a lease acquire listener no more once it unsubscribes', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const heard: string[] = [];

  const unsubscribe = ctx.port.subscribeToLeaseAcquires((name, label) => {
    heard.push(`${name} ${label}`);
  });

  unsubscribe();

  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  expect(heard).toStrictEqual([]);
});

test('it holds a lease acquisition while the lease hold lasts', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startLeaseHold();

  const acquiring = ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  await waitFor(() => {
    expect(ctx.port.countHeldLeases()).toBe(1);
  });

  expect(Bun.peek.status(acquiring)).toBe('pending');
});

test('it lets a held lease acquisition through once the lease hold stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startLeaseHold();

  const acquiring = ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  await waitFor(() => {
    expect(ctx.port.countHeldLeases()).toBe(1);
  });

  const statusWhileHeld = Bun.peek.status(acquiring);

  ctx.port.stopLeaseHold();

  const lease = await acquiring;

  expect(statusWhileHeld).toBe('pending');
  expect(lease.owner.label).toBe('atc-d1');
});

test('it holds a lease release while the release hold lasts', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  ctx.port.startReleaseHold();

  const releasing = ctx.port.releaseLease('imp-a', 'atc-d1');

  await waitFor(() => {
    expect(ctx.port.countHeldReleases()).toBe(1);
  });

  expect(Bun.peek.status(releasing)).toBe('pending');
});

test('it lets a held lease release through once the release hold stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.acquireLease('imp-a', 'atc-d1', 60);

  ctx.port.startReleaseHold();

  const releasing = ctx.port.releaseLease('imp-a', 'atc-d1');

  await waitFor(() => {
    expect(ctx.port.countHeldReleases()).toBe(1);
  });

  const statusWhileHeld = Bun.peek.status(releasing);

  ctx.port.stopReleaseHold();

  const released = await releasing;

  expect(statusWhileHeld).toBe('pending');
  expect(released).toBeTrue();
});

test('it holds an imp destroy while the destroy hold lasts', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startDestroyHold();

  const destroying = ctx.port.destroyImp('imp-a');

  await waitFor(() => {
    expect(ctx.port.countHeldDestroys()).toBe(1);
  });

  expect(Bun.peek.status(destroying)).toBe('pending');
  expect(ctx.port.collectImpNames()).toStrictEqual(['imp-a']);
});

test('it lets a held imp destroy through once the destroy hold stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startDestroyHold();

  const destroying = ctx.port.destroyImp('imp-a');

  await waitFor(() => {
    expect(ctx.port.countHeldDestroys()).toBe(1);
  });

  const statusWhileHeld = Bun.peek.status(destroying);

  ctx.port.stopDestroyHold();

  await destroying;

  expect(statusWhileHeld).toBe('pending');
  expect(ctx.port.collectImpNames()).toStrictEqual([]);
});

test('it fails a held imp destroy with the destroy failure set while it was held', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startDestroyHold();

  const destroying = ctx.port.destroyImp('imp-a');

  await waitFor(() => {
    expect(ctx.port.countHeldDestroys()).toBe(1);
  });

  ctx.port.setDestroyFailure('SERVICE_UNAVAILABLE');
  ctx.port.stopDestroyHold();

  await expect(destroying).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'impd could not destroy imp-a',
  });
});

test('it fails every imp destroy with the code it is given while destroys fail', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setDestroyFailure('SERVICE_UNAVAILABLE');

  await expect(ctx.port.destroyImp('imp-a')).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'impd could not destroy imp-a',
  });
});

test('it keeps the imp a failed destroy left', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setDestroyFailure('SERVICE_UNAVAILABLE');

  await Promise.allSettled([ctx.port.destroyImp('imp-a')]);

  expect(ctx.port.collectImpNames()).toStrictEqual(['imp-a']);
});

test('it destroys imps again once the destroy failure is cleared', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setDestroyFailure('SERVICE_UNAVAILABLE');

  const failedDestroy = ctx.port.destroyImp('imp-a');

  await Promise.allSettled([failedDestroy]);

  ctx.port.setDestroyFailure(null);

  await ctx.port.destroyImp('imp-a');

  await expect(failedDestroy).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'impd could not destroy imp-a',
  });

  expect(ctx.port.collectImpNames()).toStrictEqual([]);
});

test('it fails the next version checks as an unreachable impd', async () => {
  const ctx = setupTest();

  ctx.port.setVersionFailures(1);

  await expect(ctx.port.verifyVersion()).rejects.toMatchObject({
    code: 'UNREACHABLE',
    message: 'impd did not answer',
  });
});

test('it passes a version check once the failures are spent', async () => {
  const ctx = setupTest();

  ctx.port.setVersionFailures(1);

  const failedCheck = ctx.port.verifyVersion();

  await Promise.allSettled([failedCheck]);

  const passedCheck = ctx.port.verifyVersion();

  await expect(failedCheck).rejects.toMatchObject({
    code: 'UNREACHABLE',
    message: 'impd did not answer',
  });

  await expect(passedCheck).toResolve();
});

test('it counts each version check that failed as an unreachable impd', async () => {
  const ctx = setupTest();

  ctx.port.setVersionFailures(2);

  await Promise.allSettled([ctx.port.verifyVersion(), ctx.port.verifyVersion()]);
  await ctx.port.verifyVersion();

  expect(ctx.port.countFailedVersionChecks()).toBe(2);
});

test('it exits 1 from a command whose argv holds the failing text without running it', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setCommandFailure('ran');

  const result = await ctx.port.runCommand('imp-a', {
    argv: ['touch', join(ctx.directory, 'ran')],
  });

  const ran = await Bun.file(join(ctx.directory, 'ran')).exists();

  expect({
    code: result.code,
    stdout: Buffer.from(result.stdout).toString(),
    stderr: Buffer.from(result.stderr).toString(),
  }).toStrictEqual({ code: 1, stdout: '', stderr: 'the command failed\n' });

  expect(ran).toBe(false);
});

test('it runs commands again once the command failure is cleared', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setCommandFailure('echo');

  const failed = await ctx.port.runCommand('imp-a', { argv: ['echo', 'ran'] });

  ctx.port.setCommandFailure(null);

  const result = await ctx.port.runCommand('imp-a', { argv: ['echo', 'ran'] });

  expect({
    code: failed.code,
    stdout: Buffer.from(failed.stdout).toString(),
    stderr: Buffer.from(failed.stderr).toString(),
  }).toStrictEqual({ code: 1, stdout: '', stderr: 'the command failed\n' });

  expect(Buffer.from(result.stdout).toString()).toBe('ran\n');
});

test('it refuses a command in an imp it does not hold with NOT_FOUND', async () => {
  const ctx = setupTest();

  await expect(ctx.port.runCommand('imp-a', { argv: ['true'] })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
});

test('it refuses a command in a sleeping imp with INVALID_STATE', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });
  await ctx.port.suspendImp('imp-a');

  await expect(ctx.port.runCommand('imp-a', { argv: ['true'] })).rejects.toMatchObject({
    code: 'INVALID_STATE',
    data: { state: 'sleeping', allowed: ['running'] },
  });
});

test('it records every session request it sends to impd', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const request = {
    kind: 'start',
    name: 'imp-a',
    session: 's1',
    argv: ['true'],
    env: {},
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  } as const;

  const connection = ctx.port.openSession(request, { onStarted: () => {}, onOutput: () => {} });

  await connection.outcome;

  expect(ctx.port.sessionRequests).toStrictEqual([request]);
});

test('it sends nothing for a session whose gate stays closed', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['true'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
    () => false,
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'closed',
    reason: 'closed before sending',
    closeCode: 1000,
  });

  expect(ctx.port.sessionRequests).toStrictEqual([]);
});

test('it refuses a session on an imp it does not hold with NOT_FOUND', async () => {
  const ctx = setupTest();

  const connection = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: 'NOT_FOUND',
    message: 'no imp imp-a',
    data: { kind: 'imp', name: 'imp-a' },
  });
});

test('it drops the next session request with the close code it is given', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setSessionDrops(1, 1006);

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['touch', join(ctx.directory, 'ran')],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;
  const ran = await Bun.file(join(ctx.directory, 'ran')).exists();

  expect(outcome).toStrictEqual({ kind: 'closed', reason: 'code 1006', closeCode: 1006 });
  expect(ran).toBe(false);
});

test('it answers the session request after the dropped ones', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setSessionDrops(1, 1006);

  const dropped = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const droppedOutcome = await dropped.outcome;

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['printf', 'ran'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(droppedOutcome).toStrictEqual({ kind: 'closed', closeCode: 1006, reason: 'code 1006' });
  expect(outcome).toStrictEqual({ kind: 'exit', code: 0, signal: null, offset: 3 });
});

test('it refuses the next session request with the code and data it is given', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setNextSessionFailure({ code: 'FORBIDDEN', data: { reason: 'scope', closest: null } });

  const connection = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: 'FORBIDDEN',
    message: 'impd refused the session (FORBIDDEN)',
    data: { reason: 'scope', closest: null },
  });
});

test('it refuses the next session request with the message it is given', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setNextSessionFailure({ code: null, data: null }, 'the socket closed mid-answer');

  const connection = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: null,
    message: 'the socket closed mid-answer',
    data: null,
  });
});

test('it throws from opening the next session connections', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setOpenFailures(1);

  expect(() =>
    ctx.port.openSession(
      { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
      { onStarted: () => {}, onOutput: () => {} },
    ),
  ).toThrowWithMessage(TypeError, 'the authorization header is invalid');
});

test('it ends the next session connections unreachable without sending their request', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setUpgradeFailures(1);

  const connection = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({ kind: 'unreachable', detail: 'the upgrade failed' });
  expect(ctx.port.sessionRequests).toStrictEqual([]);
  expect(ctx.port.countFailedUpgrades()).toBe(1);
});

test('it ends a start that drops CAP_SYS_ADMIN unreachable when its capability check times out, never running its gate', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setExecCheckFailures(1);

  const gates: string[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      dropSysAdmin: true,
    },
    { onStarted: () => {}, onOutput: () => {} },
    () => {
      gates.push('checked');

      return true;
    },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'unreachable',
    detail: 'system.info: The operation timed out.',
  });

  expect(gates).toStrictEqual([]);
  expect(ctx.port.sessionRequests).toStrictEqual([]);
  expect(ctx.port.countFailedExecChecks()).toBe(1);
});

test('it ends a start that requires the broker unreachable when its capability check times out, sending nothing', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setExecCheckFailures(1);

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'unreachable',
    detail: 'system.info: The operation timed out.',
  });

  expect(ctx.port.sessionRequests).toStrictEqual([]);
});

test('it sends an attach while a capability check failure waits, keeping that failure for a start', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setExecCheckFailures(1);

  const connection = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await connection.outcome;

  expect(ctx.port.sessionRequests).toStrictEqual([
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
  ]);

  expect(ctx.port.countFailedExecChecks()).toBe(0);
});

test('it holds a session connection open without sending its request while upgrades are held', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startUpgradeHold();

  ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    { onStarted: () => {}, onOutput: () => {} },
  );

  expect(ctx.port.countHeldUpgrades()).toBe(1);
  expect(ctx.port.sessionRequests).toStrictEqual([]);
});

test('it sends each held session request once the upgrade hold stops', async () => {
  const ctx = setupTest();
  let output = '';

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startUpgradeHold();

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sh', '-c', 'stty -echo; printf ran; read _'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (data) => {
        output += new TextDecoder().decode(data);
      },
    },
  );

  await waitFor(() => {
    expect(ctx.port.countHeldUpgrades()).toBe(1);
  });

  const requestsWhileHeld = ctx.port.sessionRequests.length;

  ctx.port.stopUpgradeHold();

  // The command exits only after the test has read its output, so no byte races the exit.
  await waitFor(() => {
    expect(output).toBe('ran');
  });

  connection.write(new TextEncoder().encode('\n'));

  const outcome = await connection.outcome;

  expect(requestsWhileHeld).toBe(0);
  expect(outcome).toStrictEqual({ kind: 'exit', code: 0, signal: null, offset: 3 });
  expect(ctx.port.countHeldUpgrades()).toBe(0);
});

test('it holds every session answer back while the answer hold lasts', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startAnswerHold();

  const started: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(ctx.port.countHeldAnswers()).toBe(1);
  });

  expect(started).toStrictEqual([]);
});

test('it sends every held answer once the answer hold stops', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.startAnswerHold();

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['printf', 'ran'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.countHeldAnswers()).toBe(1);
  });

  ctx.port.stopAnswerHold();

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({ kind: 'exit', code: 0, signal: null, offset: 3 });
});

test('it starts an exact resume the overlap it is given before the offset asked for', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.resumeOverlap = 2;

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'printf abcdef; sleep 30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(6);
  });

  const chunks: Uint8Array[] = [];

  ctx.port.openSession(
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      resumeFrom: { executionGeneration: ctx.port.getGeneration('imp-a', 's1'), offset: 4 },
      wake: false,
    },
    {
      onStarted: () => {},
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toBe('cdef');
  });
});

test('it reads the generation and boot a started session runs under', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const started: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(started).toHaveLength(1);
  });

  expect(started).toStrictEqual([
    {
      created: true,
      output: {
        continuity: 'offsets',
        bootId: ctx.port.getBootID('imp-a'),
        executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
        bufferStart: 0,
        end: 0,
        offset: 0,
        prelude: 0,
        coldBoots: [
          { bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() },
        ],
      },
    },
  ]);
});

test('it throws reading the generation of a session the imp does not run', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  expect(() => ctx.port.getGeneration('imp-a', 's1')).toThrowWithMessage(
    Error,
    'no session s1 on imp imp-a',
  );
});

test('it reads the command line of the process a session runs', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const started: ImpSessionStarted[] = [];

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(started).toHaveLength(1);
  });

  expect(ctx.port.getProcessArgv('imp-a', 's1')).toStrictEqual(['sleep', '30']);
});

test('it throws reading the command line of a session the imp does not run', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  expect(() => ctx.port.getProcessArgv('imp-a', 's1')).toThrowWithMessage(
    Error,
    'no session s1 on imp imp-a',
  );
});

test('it writes what a connection sends to the session process', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const chunks: Uint8Array[] = [];
  const started = Promise.withResolvers<void>();

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['cat'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {
        started.resolve();
      },
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await started.promise;

  connection.write(new TextEncoder().encode(`typed${KEYS.enter}`));

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toInclude('typed');
  });
});

test('it delivers a signal a connection sends to the session process', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const started = Promise.withResolvers<void>();

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sleep', '30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {
        started.resolve();
      },
      onOutput: () => {},
    },
  );

  await started.promise;

  connection.sendSignal('SIGKILL');

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({ kind: 'exit', code: 1, signal: null, offset: 0 });
});

test('it answers a resume from another generation with the running one and data from the ring start', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'printf abc; sleep 30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(3);
  });

  opened.close();

  const started: ImpSessionStarted[] = [];
  const chunks: Uint8Array[] = [];

  ctx.port.openSession(
    {
      kind: 'attach',
      name: 'imp-a',
      session: 's1',
      cols: 80,
      rows: 24,
      resumeFrom: { executionGeneration: 'f'.repeat(32), offset: 2 },
      wake: false,
    },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toBe('abc');
  });

  expect(started).toStrictEqual([
    {
      created: false,
      output: {
        continuity: 'offsets',
        bootId: ctx.port.getBootID('imp-a'),
        executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
        bufferStart: 0,
        end: 3,
        offset: 0,
        prelude: 0,
        coldBoots: [
          { bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() },
        ],
        resume: {
          kind: 'generation_changed',
          executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
          firstOffset: 0,
        },
      },
    },
  ]);
});

test('it starts a fresh attach on a wrapped ring at the next line, after the mode prelude', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  // 300000 bytes of output wrap the 262144-byte ring, and the terminal
  // writes the line break as two bytes, so the run ends at offset 300006.
  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: [
        'bash',
        '-c',
        String.raw`head -c 300000 /dev/zero | tr '\0' a; printf '\nTAIL'; sleep 30`,
      ],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(300_006);
  });

  const started: ImpSessionStarted[] = [];
  const chunks: Uint8Array[] = [];

  ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: false },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toBe('\u001B[0mTAIL');
  });

  expect(started).toStrictEqual([
    {
      created: false,
      output: {
        continuity: 'offsets',
        bootId: ctx.port.getBootID('imp-a'),
        executionGeneration: ctx.port.getGeneration('imp-a', 's1'),
        bufferStart: 300_006 - 262_144,
        end: 300_006,
        offset: 300_002,
        prelude: 4,
        coldBoots: [
          { bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() },
        ],
      },
    },
  ]);
});

test('it finds no undelivered exit for a session whose process still runs', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'printf up; sleep 30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(2);
  });

  expect(ctx.port.findUndeliveredExit('imp-a', 's1')).toBeNull();
});

test('it delivers an exit no connection received to the next attach, with the generation it ended', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sh', '-c', 'while [ ! -e go ]; do sleep 0.01; done; exit 3'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(0);
  });

  opened.close();

  const generation = ctx.port.getGeneration('imp-a', 's1');

  writeFileSync(join(ctx.directory, 'go'), '');

  await waitFor(() => {
    expect(ctx.port.findUndeliveredExit('imp-a', 's1')).toStrictEqual({ code: 3 });
  });

  const started: ImpSessionStarted[] = [];

  const attached = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: false },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  const outcome = await attached.outcome;

  expect(started).toStrictEqual([
    {
      created: false,
      output: {
        continuity: 'offsets',
        bootId: ctx.port.getBootID('imp-a'),
        executionGeneration: generation,
        bufferStart: 0,
        end: 0,
        offset: 0,
        prelude: 0,
        coldBoots: [
          { bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() },
        ],
        previous: { executionGeneration: generation, end: 0, exitCode: 3 },
      },
    },
  ]);

  expect(outcome).toStrictEqual({ kind: 'exit', code: 3, signal: null, offset: 0 });
});

test('it answers an attach after the exit was delivered with NO_SESSION and the generation that ended', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sh', '-c', 'while [ ! -e go ]; do sleep 0.01; done; exit 3'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(0);
  });

  opened.close();

  const generation = ctx.port.getGeneration('imp-a', 's1');

  writeFileSync(join(ctx.directory, 'go'), '');

  await waitFor(() => {
    expect(ctx.port.findUndeliveredExit('imp-a', 's1')).toStrictEqual({ code: 3 });
  });

  await ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: false },
    { onStarted: () => {}, onOutput: () => {} },
  ).outcome;

  const attached = ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: false },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await attached.outcome;

  expect(outcome).toStrictEqual({
    kind: 'failed',
    code: 'NO_SESSION',
    message: 'no session s1',
    data: {
      bootId: ctx.port.getBootID('imp-a'),
      coldBoots: [{ bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() }],
      previous: { executionGeneration: generation, end: 0, exitCode: 3 },
    },
  });
});

test('it resizes the terminal of the session a connection holds', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const chunks: Uint8Array[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'trap "stty size" WINCH; printf ready; while :; do sleep 0.05; done'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toBe('ready');
  });

  connection.resize(100, 30);

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toBe('ready30 100\r\n');
  });
});

test('it runs a start that requires the broker once a broker failure stops', async () => {
  const ctx = setupTest();

  ctx.port.setIdentity(buildMockImpIdentity({ grantable: ['glm'] }));

  ctx.port.createSecret('glm', 'custom', [
    { host: 'api.z.ai', header: 'authorization', scheme: 'bearer' },
  ]);

  await ctx.port.createImp({ name: 'atc-s1' });
  await ctx.port.createGrant('atc-s1', 'glm');

  ctx.port.startBrokerFailure();

  const refused = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's0',
      argv: ['printf', 'ran'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const refusedOutcome = await refused.outcome;

  ctx.port.stopBrokerFailure();

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'atc-s1',
      session: 's1',
      argv: ['printf', 'ran'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
      require: ['broker'],
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  const outcome = await connection.outcome;

  expect(refusedOutcome).toStrictEqual({
    kind: 'failed',
    code: 'PRECONDITION_FAILED',
    message: 'the broker is not ready in imp atc-s1',
    data: { reason: 'broker_not_ready', detail: 'the broker CA did not install' },
  });

  expect(outcome).toStrictEqual({ kind: 'exit', code: 0, signal: null, offset: 3 });
});

test('it sends nothing for a session whose gate throws', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['true'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
    () => {
      throw new Error('the gate broke');
    },
  );

  const outcome = await connection.outcome;

  expect(outcome).toStrictEqual({
    kind: 'closed',
    reason: 'closed before sending',
    closeCode: 1000,
  });

  expect(ctx.port.sessionRequests).toStrictEqual([]);
});

test('it starts a session with a relative working directory from the root, as impd does, even once the test gives a home', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  mkdirSync(join(ctx.directory, 'work'));

  ctx.port.setHomeDir(join(ctx.directory, 'home'));

  const chunks: Uint8Array[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['pwd'],
      env: {},
      cwd: relative('/', join(ctx.directory, 'work')),
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await connection.outcome;

  expect(Buffer.concat(chunks).toString()).toBe(`${join(ctx.directory, 'work')}\r\n`);
});

test('it starts a session with the guest home as HOME once the test gives one', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  ctx.port.setHomeDir(ctx.directory);

  const chunks: Uint8Array[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sh', '-c', 'cd && pwd'],
      env: {},
      cwd: '/',
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await connection.outcome;

  expect(Buffer.concat(chunks).toString()).toBe(`${ctx.directory}\r\n`);
});

test('it finds no undelivered exit once an attach has delivered it', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['sh', '-c', 'while [ ! -e go ]; do sleep 0.01; done; exit 3'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    { onStarted: () => {}, onOutput: () => {} },
  );

  await waitFor(() => {
    expect(ctx.port.getEnd('imp-a', 's1')).toBe(0);
  });

  opened.close();

  writeFileSync(join(ctx.directory, 'go'), '');

  await waitFor(() => {
    expect(ctx.port.findUndeliveredExit('imp-a', 's1')).toStrictEqual({ code: 3 });
  });

  await ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: false },
    { onStarted: () => {}, onOutput: () => {} },
  ).outcome;

  expect(ctx.port.findUndeliveredExit('imp-a', 's1')).toBeNull();
});

test('it finds no undelivered exit for a session the imp does not hold', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  expect(ctx.port.findUndeliveredExit('imp-a', 's-unknown')).toBeNull();
});

test('it records the spec of each imp it is asked to create, in order', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a', image: 'base', memoryMib: 512 });
  await ctx.port.createImp({ name: 'imp-b' });

  expect(ctx.port.createSpecs).toStrictEqual([
    { name: 'imp-a', image: 'base', memoryMib: 512 },
    { name: 'imp-b' },
  ]);
});

test('it detaches a live connection as lost and stops its process when the imp sleeps', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const chunks: Uint8Array[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'echo $$; exec sleep 30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toMatch(/^\d+\r\n$/u);
  });

  const pid = Buffer.concat(chunks).toString().trim();
  const end = ctx.port.getEnd('imp-a', 's1');

  await ctx.port.suspendImp('imp-a');

  const outcome = await connection.outcome;

  await waitFor(async () => {
    const ps = await run(['ps', '-o', 'state=', '-p', pid]);

    expect(ps.stdout).toStartWith('T');
  });

  expect(outcome).toStrictEqual({ kind: 'detached', reason: 'lost', offset: end });
});

test('it continues a stopped process under the same generation when the imp wakes from memory', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const chunks: Uint8Array[] = [];

  const opened = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'echo $$; exec sleep 30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toMatch(/^\d+\r\n$/u);
  });

  const pid = Buffer.concat(chunks).toString().trim();
  const generation = ctx.port.getGeneration('imp-a', 's1');

  await ctx.port.suspendImp('imp-a');

  await opened.outcome;

  await waitFor(async () => {
    const ps = await run(['ps', '-o', 'state=', '-p', pid]);

    expect(ps.stdout).toStartWith('T');
  });

  const started: ImpSessionStarted[] = [];

  ctx.port.openSession(
    { kind: 'attach', name: 'imp-a', session: 's1', cols: 80, rows: 24, wake: true },
    {
      onStarted: (sessionStarted) => {
        started.push(sessionStarted);
      },
      onOutput: () => {},
    },
  );

  await waitFor(() => {
    expect(started).toHaveLength(1);
  });

  await waitFor(async () => {
    const ps = await run(['ps', '-o', 'state=', '-p', pid]);

    expect(ps.stdout).toStartWith('S');
  });

  expect(started).toStrictEqual([
    {
      created: false,
      output: {
        continuity: 'offsets',
        bootId: ctx.port.getBootID('imp-a'),
        executionGeneration: generation,
        bufferStart: 0,
        end: Buffer.concat(chunks).length,
        offset: 0,
        prelude: 0,
        coldBoots: [
          { bootId: ctx.port.getBootID('imp-a'), cause: 'start', at: expect.toBeString() },
        ],
      },
    },
  ]);

  expect(ctx.port.getGeneration('imp-a', 's1')).toBe(generation);
});

test('it closes a live connection and kills its process when the imp is destroyed', async () => {
  const ctx = setupTest();

  await ctx.port.createImp({ name: 'imp-a' });

  const chunks: Uint8Array[] = [];

  const connection = ctx.port.openSession(
    {
      kind: 'start',
      name: 'imp-a',
      session: 's1',
      argv: ['bash', '-c', 'echo $$; exec sleep 30'],
      env: {},
      cwd: ctx.directory,
      cols: 80,
      rows: 24,
    },
    {
      onStarted: () => {},
      onOutput: (chunk) => {
        chunks.push(chunk);
      },
    },
  );

  await waitFor(() => {
    expect(Buffer.concat(chunks).toString()).toMatch(/^\d+\r\n$/u);
  });

  const pid = Buffer.concat(chunks).toString().trim();

  await ctx.port.destroyImp('imp-a');

  const outcome = await connection.outcome;

  await waitFor(() => {
    expect(() => process.kill(Number(pid), 0)).toThrow();
  });

  expect(outcome).toStrictEqual({ kind: 'closed', reason: 'imp destroyed', closeCode: 1000 });
});

test('it owns a lease under the principal it was created with', async () => {
  const port = createStubImpPort('token:ci');

  await port.createImp({ name: 'imp-a' });

  const lease = await port.acquireLease('imp-a', 'atc-d1', 60);

  expect(lease.owner).toStrictEqual({
    principal: 'token:ci',
    display: 'token:ci',
    label: 'atc-d1',
  });
});

test('it stops every forward once the test finishes without a stop', () => {
  // The directory registers first, so its removal runs after the check
  // below and only the forward's own stop can take the socket away first.
  const temporaryDirectory = createTempDir('atc-stub-imp-port-');
  const guestPath = join(temporaryDirectory.path, 'guest.sock');
  let left: boolean | null = null;

  // Runs after the port's own release, which registers later; it records
  // whether that release left the socket.
  registerTestCleanup(() => {
    left = existsSync(guestPath);
  });

  const port = createStubImpPort();

  port.openReverseForward('imp-a', guestPath, () => {});

  onTestFinished(() => {
    expect(left).toBeFalse();
  });
});

test('it stops every forward once stopped', async () => {
  const ctx = setupTest();
  const guestPath = join(ctx.directory, 'guest.sock');

  ctx.port.openReverseForward('imp-a', guestPath, () => {});

  await ctx.port.stop();

  expect(existsSync(guestPath)).toBeFalse();
});
