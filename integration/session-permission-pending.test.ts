import { expect, test } from 'bun:test';
import { startTestDaemon } from '@atc/app/test-utils/start-test-daemon';
import { parseConfig } from '@atc/config';
import { getRecord } from '@atc/core/test-utils/get-record';
import { startInProcessMCP } from '@atc/mcp/test-utils/start-in-process-mcp';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { waitFor } from '@zgeoff/testing';
import { buildAgentAdapters } from '../packages/app/src/agents/build-agent-adapters';
import { SHIPPED_HARNESS_PLUGINS } from '../packages/app/src/plugins/shipped-harness-plugins';

async function setupTest() {
  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-permission-pending-',
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: { claude: { bin: 'bash', args: ['-c', 'sleep 30'] } },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const mcp = await startInProcessMCP({ socketPath: daemon.socketPath, build: daemon.build });

  const spawned = await daemon.client.sendRequest('session.spawn', {
    cwd: daemon.directory,
    agent: 'claude',
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  const sendNotification = async (type: string, message: string) => {
    await daemon.sendHookLines({
      atcId: sessionID,
      agent: 'claude',
      event: 'Notification',
      payload: { message, notification_type: type },
    });

    await waitFor(async () => {
      const listed = await daemon.client.sendRequest('session.list');

      expect(JSON.stringify(listed)).toInclude(message);
    });
  };

  // A notice that is no permission prompt sets no state, so a later report that does show tells
  // when the daemon has read it.
  const sendNoticeThatSetsNoState = async (type: string, message: string) => {
    await daemon.sendHookLines({
      atcId: sessionID,
      agent: 'claude',
      event: 'Notification',
      payload: { message, notification_type: type, session_id: 'agent-session-notice' },
    });

    await waitFor(async () => {
      const listed = await daemon.client.sendRequest('session.list');

      expect(JSON.stringify(listed)).toInclude('agent-session-notice');
    });
  };

  return { daemon, mcp, sessionID, sendNotification, sendNoticeThatSetsNoState };
}

test('it refuses a submitted line while a permission prompt is pending', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  expect(
    ctx.daemon.client.sendRequest('session.submit', { session: ctx.sessionID, text: 'no' }),
  ).rejects.toMatchObject({ code: 'permission_pending' });
});

test('it takes a submitted line again once the session moves on', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  await ctx.daemon.sendHookLines({
    atcId: ctx.sessionID,
    agent: 'claude',
    event: 'UserPromptSubmit',
    payload: { prompt: 'carry on' },
  });

  await waitFor(async () => {
    const submitted = await ctx.daemon.client.sendRequest('session.submit', {
      session: ctx.sessionID,
      text: 'go',
    });

    expect(submitted).toStrictEqual({});
  });
});

test('it takes a submitted line while an idle notification is pending', async () => {
  const ctx = await setupTest();

  await ctx.sendNoticeThatSetsNoState('idle_prompt', 'Claude is waiting for your input');

  const submitted = await ctx.daemon.client.sendRequest('session.submit', {
    session: ctx.sessionID,
    text: 'go',
  });

  expect(submitted).toStrictEqual({});
});

test('it takes raw input while a permission prompt is pending', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  const input = await ctx.daemon.client.sendRequest('session.input', {
    session: ctx.sessionID,
    data: '2',
  });

  expect(input).toStrictEqual({});
});

test('it keeps refusing a submitted line after a statusline report', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  await ctx.daemon.sendHookLines({
    atcId: ctx.sessionID,
    agent: 'claude',
    event: 'Statusline',
    payload: { session_id: 'agent-session-1' },
  });

  await waitFor(async () => {
    const listed = await ctx.daemon.client.sendRequest('session.list');

    expect(JSON.stringify(listed)).toInclude('agent-session-1');
  });

  expect(
    ctx.daemon.client.sendRequest('session.submit', { session: ctx.sessionID, text: 'no' }),
  ).rejects.toMatchObject({ code: 'permission_pending' });
});

test('it keeps refusing a submitted line after a notification of another type', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');
  await ctx.sendNoticeThatSetsNoState('agent_completed', 'A background agent finished');

  expect(
    ctx.daemon.client.sendRequest('session.submit', { session: ctx.sessionID, text: 'no' }),
  ).rejects.toMatchObject({ code: 'permission_pending' });
});

test('it keeps refusing a submitted line after a client attaches', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  await ctx.daemon.client.sendRequest('session.attach', {
    session: ctx.sessionID,
    cols: 80,
    rows: 24,
  });

  expect(
    ctx.daemon.client.sendRequest('session.submit', { session: ctx.sessionID, text: 'no' }),
  ).rejects.toMatchObject({ code: 'permission_pending' });
});

test('it takes a submitted line again after an idle notice ends a dismissed prompt', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  await ctx.daemon.sendHookLines({
    atcId: ctx.sessionID,
    agent: 'claude',
    event: 'Notification',
    payload: {
      message: 'Claude is waiting for your input',
      notification_type: 'idle_prompt',
    },
  });

  await waitFor(async () => {
    const submitted = await ctx.daemon.client.sendRequest('session.submit', {
      session: ctx.sessionID,
      text: 'go',
    });

    expect(submitted).toStrictEqual({});
  });
});

test('it points a refused typed line at atc_terminal_choose', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  const typed = await ctx.mcp.sendToolCall('atc_terminal_type', {
    session: ctx.sessionID,
    text: 'no',
  });

  expect(typed.isError).toBe(true);
  expect(typed.text).toInclude('permission_pending');
  expect(typed.text).toInclude('atc_terminal_choose');
});
