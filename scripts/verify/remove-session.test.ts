import { expect, test } from 'bun:test';
import { startTestDaemon } from '@atc/app/test-utils/start-test-daemon';
import { buildStubHeadlessTurns } from '@atc/daemon/test-utils/build-stub-headless-turns';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { removeSession } from './remove-session.ts';

async function setupTest() {
  const headless = buildStubHeadlessTurns();

  const daemon = await startTestDaemon({
    prefix: 'atc-verify-remove-session-',
    options: () => ({
      adapter: buildMockAgentAdapter({ takesMessages: true, headless: headless.headless }),
      startProcess: headless.startProcess,
    }),
  });

  const endpoints = {
    root: daemon.directory,
    home: daemon.directory,
    stub: daemon.directory,
    config: daemon.directory,
    socket: daemon.socketPath,
    events: daemon.eventsSocketPath,
    db: daemon.dbPath,
    daemonLog: daemon.directory,
    remote: 'http://127.0.0.1:1',
    gateway: 'http://127.0.0.1:1',
    gatewayWrong: 'http://127.0.0.1:1',
  };

  return { daemon, headless, endpoints };
}

test('it forgets a headless session in the middle of its turn', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.procedures.session.spawn({
    cwd: ctx.daemon.directory,
    name: 'wv-headless',
    mode: 'headless',
    prompt: 'check the hangar',
  });

  await ctx.headless.waitForTurn(0);

  const removed = await removeSession(ctx.endpoints, 'wv-headless');
  const listed = await ctx.daemon.client.procedures.session.list({});

  expect({ removed, sessions: listed.sessions }).toStrictEqual({
    removed: { forgotten: [spawned.session.id] },
    sessions: [],
  });
});
