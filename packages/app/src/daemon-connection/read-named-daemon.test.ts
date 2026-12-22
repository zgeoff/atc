import { expect, mock, test } from 'bun:test';
import { chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { parseConfig } from '@atc/config';
import { getRecord } from '@atc/core/test-utils/get-record';
import { startInProcessMCP } from '@atc/mcp/test-utils/start-in-process-mcp';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { SHIPPED_HARNESS_PLUGINS } from '../plugins/shipped-harness-plugins';
import { buildMockRemoteDaemon } from '../test-utils/build-mock-remote-daemon';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { readNamedDaemon } from './read-named-daemon';

async function setupTest() {
  // Codex and Grok start with flags that make a bare sleep exit, so a script that ignores them
  // keeps the session alive.
  const scripts = createTempDir('atc-permission-pending-bin-');
  const sleeper = join(scripts.path, 'sleeper');

  await Bun.write(sleeper, '#!/bin/sh\nsleep 30\n');

  await chmod(sleeper, 0o755);

  const daemon = await startTestDaemon({
    prefix: 'atc-daemon-permission-pending-',
    options: () => ({
      adapters: buildAgentAdapters(
        parseConfig(SHIPPED_HARNESS_PLUGINS, {
          agents: {
            claude: { bin: sleeper },
            codex: { bin: sleeper },
            grok: { bin: sleeper },
          },
        }),
        buildMockHostServices(),
      ),
    }),
  });

  const mcp = await startInProcessMCP({
    socketPath: daemon.socketPath,
    build: daemon.build,
  });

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
      payload: {
        message,
        notification_type: type,
        session_id: 'agent-session-notice',
      },
    });

    await waitFor(async () => {
      const listed = await daemon.client.sendRequest('session.list');

      expect(JSON.stringify(listed)).toInclude('agent-session-notice');
    });
  };

  return {
    daemon,
    mcp,
    sessionID,
    sendNotification,
    sendNoticeThatSetsNoState,
  };
}

test('it returns the daemon the name selects and exits nothing', () => {
  const daemon = buildMockRemoteDaemon({ name: 'box' });
  const exit = mock<(code: number) => void>();

  const picked = readNamedDaemon('box', 'atc mcp', {
    loadConfig: () => ({ daemons: new Map([['box', daemon]]), daemonErrors: [] }),
    configFile: '/home/a/.config/atc/config.json',
    io: { printError: () => {}, exit },
  });

  expect(picked).toStrictEqual(daemon);
  expect(exit).not.toHaveBeenCalled();
});

test('it prints the refusal of an unknown name under the command and exits 1', () => {
  const printError = mock<(line: string) => void>();
  const exit = mock<(code: number) => void>();

  const picked = readNamedDaemon('lab', 'atc mcp', {
    loadConfig: () => ({
      daemons: new Map([['box', buildMockRemoteDaemon({ name: 'box' })]]),
      daemonErrors: [],
    }),
    configFile: '/home/a/.config/atc/config.json',
    io: { printError, exit },
  });

  expect(picked).toBeNull();

  expect(printError).toHaveBeenCalledExactlyOnceWith(
    "atc mcp: the daemons map of /home/a/.config/atc/config.json holds no daemon 'lab'; it holds box. atc did not fall back to the local daemon.",
  );

  expect(exit).toHaveBeenCalledExactlyOnceWith(1);
});

test('it refuses a submitted line while a permission prompt is pending', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');

  await expect(
    ctx.daemon.client.sendRequest('session.submit', {
      session: ctx.sessionID,
      text: 'no',
    }),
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

    expect(submitted).toStrictEqual({ turn: expect.toBeNumber() });
  });
});

test('it takes a submitted line while an idle notification is pending', async () => {
  const ctx = await setupTest();

  await ctx.sendNoticeThatSetsNoState('idle_prompt', 'Claude is waiting for your input');

  const submitted = await ctx.daemon.client.sendRequest('session.submit', {
    session: ctx.sessionID,
    text: 'go',
  });

  expect(submitted).toStrictEqual({ turn: 1 });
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

  await expect(
    ctx.daemon.client.sendRequest('session.submit', {
      session: ctx.sessionID,
      text: 'no',
    }),
  ).rejects.toMatchObject({ code: 'permission_pending' });
});

test('it keeps refusing a submitted line after a notification of another type', async () => {
  const ctx = await setupTest();

  await ctx.sendNotification('permission_prompt', 'Claude needs your permission to use Bash');
  await ctx.sendNoticeThatSetsNoState('agent_completed', 'A background agent finished');

  await expect(
    ctx.daemon.client.sendRequest('session.submit', {
      session: ctx.sessionID,
      text: 'no',
    }),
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

  await expect(
    ctx.daemon.client.sendRequest('session.submit', {
      session: ctx.sessionID,
      text: 'no',
    }),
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

    expect(submitted).toStrictEqual({ turn: expect.toBeNumber() });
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

test.each<[string, string, Record<string, unknown>, string]>([
  ['codex', 'PermissionRequest', { tool_name: 'Bash' }, 'waiting for approval: Bash'],
  [
    'grok',
    'Notification',
    {
      sessionId: 'g1',
      notificationType: 'permission_prompt',
      message: 'allow the edit?',
    },
    'allow the edit?',
  ],
])(
  'it refuses a submitted line while a %s permission prompt is pending',
  async (agent, event, payload, shown) => {
    const ctx = await setupTest();

    const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
      cwd: ctx.daemon.directory,
      agent,
      cols: 80,
      rows: 24,
    });

    const sessionID = getRecord(spawned, 'session')['id'];

    await ctx.daemon.sendHookLines({ atcId: sessionID, agent, event, payload });

    await waitFor(async () => {
      const listed = await ctx.daemon.client.sendRequest('session.list');

      expect(JSON.stringify(listed)).toInclude(shown);
    });

    await expect(
      ctx.daemon.client.sendRequest('session.submit', {
        session: sessionID,
        text: 'no',
      }),
    ).rejects.toMatchObject({ code: 'permission_pending' });
  },
);

test('it refuses a typed line at a folder-trust dialog that the agent reports as a permission prompt', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.daemon.client.sendRequest('session.spawn', {
    cwd: ctx.daemon.directory,
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  const sessionID = getRecord(spawned, 'session')['id'];

  await ctx.daemon.sendHookLines({
    atcId: sessionID,
    agent: 'grok',
    event: 'Notification',
    payload: {
      sessionId: 'g1',
      notificationType: 'permission_prompt',
      message: 'Trust this folder?',
    },
  });

  await waitFor(async () => {
    const listed = await ctx.daemon.client.sendRequest('session.list');

    expect(JSON.stringify(listed)).toInclude('Trust this folder?');
  });

  const typed = await ctx.mcp.sendToolCall('atc_terminal_type', {
    session: sessionID,
    text: 'y',
  });

  const listing = await ctx.mcp.sendRequest('tools/list', {});

  const tools = JSON.stringify(listing);

  expect(typed.isError).toBe(true);
  expect(typed.text).toInclude('permission_pending');
  expect(tools).toInclude('refused the same way when the agent reports it as a permission prompt');
});
