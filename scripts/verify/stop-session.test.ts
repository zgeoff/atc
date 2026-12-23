import { expect, test } from 'bun:test';
import { startTestDaemon } from '@atc/app/test-utils/start-test-daemon';
import { buildStubHeadlessTurns } from '@atc/daemon/test-utils/build-stub-headless-turns';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { stopSession } from './stop-session.ts';

async function setupTest() {
  const headless = buildStubHeadlessTurns();

  const daemon = await startTestDaemon({
    prefix: 'atc-verify-stop-session-',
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

test('it stops a headless session in the middle of its turn, and the daemon keeps it listed', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.procedures.session.spawn({
    cwd: ctx.daemon.directory,
    name: 'wv-headless',
    mode: 'headless',
    prompt: 'check the hangar',
  });

  await ctx.headless.waitForTurn(0);

  const stopped = await stopSession(ctx.endpoints, 'wv-headless');
  const listed = await ctx.daemon.client.procedures.session.list({});

  const got = await ctx.daemon.client.procedures.session.get({
    session: spawned.session.id,
    turn: 1,
  });

  expect({
    stopped,
    listed: listed.sessions.map((session) => ({ id: session.id, alive: session.alive })),
    end: got.turn?.end,
  }).toStrictEqual({
    stopped: { id: spawned.session.id },
    listed: [{ id: spawned.session.id, alive: false }],
    end: expect.objectContaining({ kind: 'failed', reason: 'stopped' }),
  });
});
