import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { readDaemonRecord } from '@atc/lifecycle';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { openRawDaemonClient as openDaemonClient } from '@atc/protocol/test-utils/open-raw-daemon-client';
import { CONTRACT_MAJOR } from '@atcx/contract/light';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { z } from 'zod';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-tcp-');

  return {
    home: temporaryDirectory.path,
    atc: resolveATCCommand(),
    tokenFile: join(temporaryDirectory.path, 'gateway-token'),
  };
}

test('it closes a TCP connection whose token a SIGHUP reload removed', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n${'b'.repeat(32)}\n`);

  // Port 0 leaves the pick to the kernel, which holds the port from the bind
  // on; a port the test picked and freed could be taken by another socket
  // before the daemon binds it.
  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,
    args: ['--listen', '127.0.0.1:0', '--token-file', ctx.tokenFile],
  });

  // A hello answered over the unix socket means startup has returned: the
  // TCP listener is bound, the record holds its port, and the SIGHUP
  // handler is in place.
  const local = await daemon.openClient();

  await local.sendHello('atc/test');

  const port = z.number().int().parse(readDaemonRecord(daemon.paths.daemonRecordFile)?.listenPort);

  const tcp = await openDaemonClient({ hostname: '127.0.0.1', port });

  registerTestCleanup(() => {
    tcp.stop();
  });

  const closed = Promise.withResolvers<void>();

  tcp.onClose = () => {
    closed.resolve();
  };

  await tcp.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  writeFileSync(ctx.tokenFile, `${'b'.repeat(32)}\n`);

  daemon.subprocess.kill('SIGHUP');

  await closed.promise;

  await expect(tcp.sendRequest('session.list')).rejects.toMatchObject({ code: 'internal' });
});

test('it accepts a TCP handshake with a token a SIGHUP reload kept', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n${'b'.repeat(32)}\n`);

  // Port 0 leaves the pick to the kernel, which holds the port from the bind
  // on; a port the test picked and freed could be taken by another socket
  // before the daemon binds it.
  const daemon = startDaemonProcess({
    command: ctx.atc,
    home: ctx.home,
    args: ['--listen', '127.0.0.1:0', '--token-file', ctx.tokenFile],
  });

  // A hello answered over the unix socket means startup has returned: the
  // TCP listener is bound, the record holds its port, and the SIGHUP
  // handler is in place.
  const local = await daemon.openClient();

  await local.sendHello('atc/test');

  const port = z.number().int().parse(readDaemonRecord(daemon.paths.daemonRecordFile)?.listenPort);

  const removed = await openDaemonClient({ hostname: '127.0.0.1', port });

  registerTestCleanup(() => {
    removed.stop();
  });

  const reloaded = Promise.withResolvers<void>();

  removed.onClose = () => {
    reloaded.resolve();
  };

  await removed.sendHello('atc/test-gateway', { token: 'a'.repeat(32) });

  writeFileSync(ctx.tokenFile, `${'b'.repeat(32)}\n`);

  daemon.subprocess.kill('SIGHUP');

  await reloaded.promise;

  const kept = await openDaemonClient({ hostname: '127.0.0.1', port });

  registerTestCleanup(() => {
    kept.stop();
  });

  const hello = await kept.sendHello('atc/test-gateway', { token: 'b'.repeat(32) });

  expect(hello).toStrictEqual({
    // The build string differs between this checkout and a compiled binary.
    daemon: expect.stringMatching(/^atc\//u),
    daemonID: expect.stringMatching(/^[\da-f-]{36}$/u),
    major: CONTRACT_MAJOR,
    limits: { maxLine: 1_048_576, maxChunk: 65_536 },
    idempotency: { completedRetentionMs: 86_400_000 },
    lastUsedAgent: 'claude',
    peerSession: null,
    features: [
      'events.read.from-start',
      'daemon.hello.viewer',
      'session.forget.workspace',
      'session.host',
      'full-replay',
      'session.headless',
    ],
  });
});
