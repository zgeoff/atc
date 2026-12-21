import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { resolvePaths } from '@atc/config';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { startDaemon } from '@atc/daemon';
import { buildTestStoreOptions } from '@atc/daemon/test-utils/build-test-store-options';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createDaemonClient } from '@atc/protocol/client';
import { spawnNamedSession } from '@atc/protocol/test-utils/spawn-named-session';
import type { DaemonEvent } from '@atcx/contract';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildLocalTarget } from '../src/test-utils/build-local-target';

async function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-tap-');

  const env = {
    ...process.env,
    XDG_RUNTIME_DIR: temporaryDirectory.path,
    HOME: temporaryDirectory.path,
  };

  const paths = resolvePaths(env);

  const daemon = await startDaemon({
    legacyBrokerPlaceholders: [],
    socketPath: paths.daemonSocketPath,
    reporterSocketPath: join(temporaryDirectory.path, 'reporter.sock'),
    build: 'atc/test-build',
    adapter: buildMockAgentAdapter({ takesMessages: true }),
    targets: [buildLocalTarget()],
    ...buildTestStoreOptions(join(temporaryDirectory.path, 'state.db')),
    statusPath: join(temporaryDirectory.path, 'status.json'),
  });

  registerTestCleanup(() => daemon.stop());

  const events: DaemonEvent[] = [];
  const actor = createDaemonClient(paths.daemonSocketPath);

  registerTestCleanup(() => {
    actor.stop();
  });

  actor.onEvent = (event) => {
    events.push(event);
  };

  await actor.sendHello('atc/test-build');

  return {
    directory: temporaryDirectory.path,
    env,
    actor,
    events,
  };
}

test('it writes each pending message as an NDJSON line and acks it through atc tap', async () => {
  const ctx = await setupTest();

  const id = await spawnNamedSession(
    (method, params) => ctx.actor.sendRequest(method, params),
    'one',
    ctx.directory,
  );

  const first = await ctx.actor.sendRequest('session.message', {
    session: id,
    text: 'one',
  });

  const second = await ctx.actor.sendRequest('session.message', {
    session: id,
    text: 'two',
  });

  const subprocess = Bun.spawn([...resolveATCCommand(), 'tap', '--session', id], {
    env: ctx.env,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  registerTestCleanup(async () => {
    subprocess.kill();

    await subprocess.exited;
  });

  await waitFor(() => {
    expect(
      ctx.events.filter(
        (daemonEvent) => daemonEvent.ev === 'SessionMessage' && daemonEvent.status === 'delivered',
      ),
    ).toHaveLength(2);
  });

  subprocess.kill();

  const stdout = await new Response(subprocess.stdout).text();

  expect(
    stdout
      .trim()
      .split('\n')
      .map((line): unknown => JSON.parse(line)),
  ).toStrictEqual([
    {
      id: first['message'],
      from: 'owner',
      sender: { kind: 'owner', name: 'owner' },
      text: 'one',
      sentAt: expect.toBeNumber(),
    },
    {
      id: second['message'],
      from: 'owner',
      sender: { kind: 'owner', name: 'owner' },
      text: 'two',
      sentAt: expect.toBeNumber(),
    },
  ]);
});
