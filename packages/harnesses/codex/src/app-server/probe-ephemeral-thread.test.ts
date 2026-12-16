import { expect, onTestFinished, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { startCodexTerminalThread } from '../test-utils/start-codex-terminal-thread';
import { startStubCodexAppServer } from '../test-utils/start-stub-codex-app-server';
import type { StubCodexAppServerScenario } from '../test-utils/start-stub-codex-app-server';
import { createAppServerConnection } from './create-app-server-connection';
import { probeEphemeralThread } from './probe-ephemeral-thread';

async function setupTest(scenario: StubCodexAppServerScenario) {
  const temporaryDirectory = createTempDir('atc-probe-ephemeral-');
  const socket = join(temporaryDirectory.path, 'codex.sock');
  const server = startStubCodexAppServer(socket, scenario);

  onTestFinished(() => server.stop());

  const conn = await createAppServerConnection(`ws+unix://${socket}`);

  onTestFinished(() => {
    conn.dispose();
  });

  return { socket, conn };
}

test('it reports a thread the App Server started as ephemeral', async () => {
  const ctx = await setupTest({});
  const thread = await startCodexTerminalThread(ctx.socket, { ephemeral: true });
  const ephemeral = await probeEphemeralThread(ctx.conn, thread, 1000);

  expect(ephemeral).toBeTrue();
});

test('it reports a thread with a rollout as not ephemeral', async () => {
  const ctx = await setupTest({});
  const thread = await startCodexTerminalThread(ctx.socket);
  const ephemeral = await probeEphemeralThread(ctx.conn, thread, 1000);

  expect(ephemeral).toBeFalse();
});

test('it reports a thread the App Server does not hold as not ephemeral', async () => {
  const ctx = await setupTest({});
  const ephemeral = await probeEphemeralThread(ctx.conn, 'thread-missing', 1000);

  expect(ephemeral).toBeFalse();
});

test('it reports a thread as not ephemeral when the App Server does not answer in time', async () => {
  const ctx = await setupTest({ holdThreadReads: true });
  const thread = await startCodexTerminalThread(ctx.socket, { ephemeral: true });
  const ephemeral = await probeEphemeralThread(ctx.conn, thread, 20);

  expect(ephemeral).toBeFalse();
});
