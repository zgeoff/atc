import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { toSessionID } from '@atcx/contract';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { buildStubMessageBridgeHost } from '../test-utils/build-stub-message-bridge-host';
import { startCodexTerminalThread } from '../test-utils/start-codex-terminal-thread';
import { createAppServerConnection } from './create-app-server-connection';
import { probeEphemeralThread } from './probe-ephemeral-thread';
import { startCodexAppServerBridge } from './start-codex-app-server-bridge';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-codex-ephemeral-');
  const codexHome = join(temporaryDirectory.path, 'codex-home');
  const bridgeDir = join(temporaryDirectory.path, 'bridge');
  const codexOnPath = Bun.which('codex');

  invariant(typeof codexOnPath === 'string', 'no codex on PATH');

  // The real CLI refuses a CODEX_HOME that does not exist.
  mkdirSync(codexHome, { recursive: true });

  const bridge = await startCodexAppServerBridge(
    {
      session: toSessionID('s-real'),
      cwd: temporaryDirectory.path,
      env: { CODEX_HOME: codexHome },
      withheldEnv: [],
      options: { prompt: '', resume: false },
      directory: bridgeDir,
      host: buildStubMessageBridgeHost().host,
    },
    {
      bin: codexOnPath,
      planTerminal: (remote, thread) => ({ bin: codexOnPath, args: [remote, thread] }),
    },
  );

  registerTestCleanup(() => bridge.stop());

  const socket = join(bridgeDir, 'codex.sock');

  const conn = await createAppServerConnection(`ws+unix://${socket}`);

  registerTestCleanup(() => {
    conn.dispose();
  });

  await conn.sendRequest('initialize', {
    clientInfo: { name: 'atc', title: null, version: '1' },
    capabilities: { experimentalApi: true },
  });

  return { socket, conn, thread: bridge.plan.args[1] };
}

test('it reports an ephemeral fork of the bridge thread on the installed Codex App Server', async () => {
  const ctx = await setupTest();

  const forked = await ctx.conn.sendRequest('thread/fork', {
    threadId: ctx.thread,
    ephemeral: true,
    excludeTurns: true,
  });

  const fork = z.object({ thread: z.object({ id: z.string() }) }).parse(forked);

  const ephemeral = await probeEphemeralThread(ctx.conn, fork.thread.id, 5000);

  expect(ephemeral).toBeTrue();
});

test('it reports an ephemeral thread of another connection on the installed Codex App Server', async () => {
  const ctx = await setupTest();
  const thread = await startCodexTerminalThread(ctx.socket, { ephemeral: true });
  const ephemeral = await probeEphemeralThread(ctx.conn, thread, 5000);

  expect(ephemeral).toBeTrue();
});

test('it reports a new thread of another connection as not ephemeral on the installed Codex App Server', async () => {
  const ctx = await setupTest();
  const thread = await startCodexTerminalThread(ctx.socket);
  const ephemeral = await probeEphemeralThread(ctx.conn, thread, 5000);

  expect(ephemeral).toBeFalse();
});
