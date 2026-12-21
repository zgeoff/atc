import { expect, onTestFinished, test } from 'bun:test';
import {
  closeSync,
  constants,
  createReadStream,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createDaemonClient } from '@atc/protocol/client';
import { configure, getLogger, reset } from '@logtape/logtape';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { sendLinesBeforeHandshake } from '../test-utils/send-lines-before-handshake';
import { writeUntilPipeFull } from '../test-utils/write-until-pipe-full';
import { startStderrLog } from './start-stderr-log';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-non-blocking-log-');
  const fifoPath = join(temporaryDirectory.path, 'stderr');

  // The listener refuses to start without a token file.
  writeFileSync(join(temporaryDirectory.path, 'gateway-token'), `${'a'.repeat(32)}\n`);

  // A pipe made by the spawn never fills, because the runtime reads it as it fills. The test
  // needs a named pipe so the daemon's writes can block.
  await run(['mkfifo', fifoPath]);

  // A blocking open of a named pipe waits for a writer, and this process opens the writer later.
  // The non-blocking flag keeps the read open from hanging.
  const readEnd = openSync(fifoPath, constants.O_RDONLY | constants.O_NONBLOCK);

  registerTestCleanup(() => {
    closeSync(readEnd);
  });

  const startListenerDaemon = async () => {
    const writeEnd = openSync(fifoPath, constants.O_WRONLY);

    const closeWriteEnd = registerTestCleanup(() => {
      closeSync(writeEnd);
    });

    const subprocess = Bun.spawn(
      [process.execPath, join(import.meta.dir, '..', 'test-utils', 'run-listener-daemon.ts')],
      {
        env: {
          ATC_TEST_DIR: temporaryDirectory.path,
          HOME: temporaryDirectory.path,
          ATC_TEST_STATE_TEMPLATE: process.env['ATC_TEST_STATE_TEMPLATE'] ?? '',
        },
        stdout: 'pipe',
        stderr: writeEnd,
      },
    );

    registerTestCleanup(async () => {
      subprocess.kill('SIGKILL');

      await subprocess.exited;
    });

    // The daemon holds its own copy of the write end. The pipe reports end of file only after
    // every writer has closed, so the test closes its copy.
    closeWriteEnd();

    const first = await subprocess.stdout.getReader().read();

    return { subprocess, port: Number(new TextDecoder().decode(first.value).trim()) };
  };

  return { directory: temporaryDirectory.path, fifoPath, startListenerDaemon };
}

test('it answers another client while a flood of refusals fills a stderr nobody reads', async () => {
  const ctx = await setupTest();

  writeUntilPipeFull(ctx.fifoPath);

  const daemon = await ctx.startListenerDaemon();

  await sendLinesBeforeHandshake(daemon.port, 100);

  const client = createDaemonClient(join(ctx.directory, 'daemon.sock'));

  onTestFinished(() => {
    client.stop();
  });

  await client.sendHello('atc/test-build');

  const pong = await client.sendRequest('daemon.ping', {});

  expect(pong).toStrictEqual({});
});

test('it logs how many lines it dropped once the stderr reader reads again', async () => {
  const ctx = await setupTest();

  const filledBytes = writeUntilPipeFull(ctx.fifoPath);

  const daemon = await ctx.startListenerDaemon();

  const output: string[] = [];

  await sendLinesBeforeHandshake(daemon.port, 100);

  const reader = createReadStream(ctx.fifoPath, { encoding: 'utf8' });

  onTestFinished(() => reader.destroy());

  reader.on('data', (chunk) => {
    output.push(String(chunk));
  });

  // The log writes the count of dropped lines only ahead of the next line it writes, so the
  // check has to keep sending lines.
  await waitFor(async () => {
    await sendLinesBeforeHandshake(daemon.port, 1);

    expect(output.join('').slice(filledBytes)).toMatch(/^atc log dropped=\d+$/mu);
  });
});

test('it delivers every line to a stderr reader that keeps reading', async () => {
  const ctx = await setupTest();
  const daemon = await ctx.startListenerDaemon();

  const output: string[] = [];
  const reader = createReadStream(ctx.fifoPath, { encoding: 'utf8' });

  onTestFinished(() => reader.destroy());

  reader.on('data', (chunk) => {
    output.push(String(chunk));
  });

  await waitFor(() => {
    expect(output.join('')).toStartWith('atc tcp event=listening ');
  });

  // The log holds 32 lines behind the ones it is writing and drops past
  // that, however fast its reader reads, so the refusals go out in bursts
  // of 16 lines and the reader takes each burst before the next.
  for (let sent = 16; sent <= 64; sent += 16) {
    await sendLinesBeforeHandshake(daemon.port, 16);

    await waitFor(() => {
      expect(output.join('').split('\n')).toHaveLength(sent + 2);
    });
  }

  await waitFor(() => {
    expect(output.join('').split('\n')).toStrictEqual([
      expect.toStartWith('atc tcp event=listening '),
      ...Array.from(
        { length: 64 },
        () => 'atc tcp event=handshake_refused peer=127.0.0.1 reason=unexpected_line count=1',
      ),
      '',
    ]);
  });
});

test('it exits cleanly on SIGTERM while a flood of refusals fills the unread stderr', async () => {
  const ctx = await setupTest();

  writeUntilPipeFull(ctx.fifoPath);

  const daemon = await ctx.startListenerDaemon();

  await sendLinesBeforeHandshake(daemon.port, 100);

  const running = Bun.peek.status(daemon.subprocess.exited);

  daemon.subprocess.kill('SIGTERM');

  const exitCode = await daemon.subprocess.exited;

  expect(running).toBe('pending');
  expect(exitCode).toBe(0);
  expect(daemon.subprocess.signalCode).toBeNull();
});

test('it writes every line it holds at SIGTERM, and the count of the ones it dropped, to a stderr reader that starts to read after it', async () => {
  const ctx = await setupTest();

  const filledBytes = writeUntilPipeFull(ctx.fifoPath);

  const daemon = await ctx.startListenerDaemon();

  const output: string[] = [];

  await sendLinesBeforeHandshake(daemon.port, 100);

  daemon.subprocess.kill('SIGTERM');

  const reader = createReadStream(ctx.fifoPath, { encoding: 'utf8' });

  onTestFinished(() => reader.destroy());

  reader.on('data', (chunk) => {
    output.push(String(chunk));
  });

  const ended = new Promise((resolve) => {
    reader.on('end', resolve);
  });

  const exitCode = await daemon.subprocess.exited;

  await ended;

  const lines = output.join('').slice(filledBytes).split('\n');

  expect({
    exitCode,
    first: lines[0],
    middle: lines.slice(1, -1),
    last: lines.at(-1),
    total:
      lines.filter(
        (line) =>
          line === 'atc tcp event=handshake_refused peer=127.0.0.1 reason=unexpected_line count=1',
      ).length +
      lines
        .filter((line) => line.startsWith('atc log dropped='))
        .reduce((sum, line) => sum + Number(line.slice('atc log dropped='.length)), 0),
  }).toStrictEqual({
    exitCode: 0,
    first: expect.toStartWith('atc tcp event=listening '),
    middle: expect.toSatisfyAll((line: string) =>
      /^(?:atc tcp event=handshake_refused peer=127\.0\.0\.1 reason=unexpected_line count=1|atc log dropped=\d+)$/u.test(
        line,
      ),
    ),
    last: '',
    total: 100,
  });
});

test('it resolves a second stop that overlaps the first only once every line it holds is written', async () => {
  const temporaryDirectory = createTempDir('atc-stderr-log-');
  const outputPath = join(temporaryDirectory.path, 'stderr');
  const fd = openSync(outputPath, 'w');

  onTestFinished(() => {
    closeSync(fd);
  });

  const log = await startStderrLog(fd);

  onTestFinished(() => reset());

  for (let count = 1; count <= 100; count++) {
    const line = `atc tcp event=handshake_refused peer=127.0.0.1 reason=unexpected_line count=${String(count)}`;

    getLogger(['atc', 'tcp']).info('{line}', { line });
  }

  const first = log.stop();

  await log.stop();

  const written = readFileSync(outputPath, 'utf8');

  await first;

  expect(written).toBe(
    Array.from(
      { length: 100 },
      (_, index) =>
        `atc tcp event=handshake_refused peer=127.0.0.1 reason=unexpected_line count=${String(index + 1)}\n`,
    ).join(''),
  );
});

test('it writes its lines when an earlier owner of the process left LogTape configured', async () => {
  const temporaryDirectory = createTempDir('atc-stderr-log-');
  const outputPath = join(temporaryDirectory.path, 'stderr');
  const fd = openSync(outputPath, 'w');

  onTestFinished(() => {
    closeSync(fd);
  });

  await configure({
    reset: true,
    sinks: { left: () => {} },
    loggers: [{ category: ['atc'], sinks: ['left'] }],
  });

  onTestFinished(() => reset());

  const log = await startStderrLog(fd);

  getLogger(['atc', 'tcp']).info('{line}', {
    line: 'atc tcp event=listening host=127.0.0.1 port=0',
  });

  await log.stop();

  expect(readFileSync(outputPath, 'utf8')).toBe('atc tcp event=listening host=127.0.0.1 port=0\n');
});
