import { expect, test } from 'bun:test';
import { startTestDaemon } from '@atc/app/test-utils/start-test-daemon';
import { LOCAL_TARGET, parseConfig } from '@atc/config';
import { getRecord } from '@atc/core/test-utils/get-record';
import { buildMockExecutionTarget } from '@atc/daemon/test-utils/build-mock-execution-target';
import { buildStubMemoryProvider } from '@atc/daemon/test-utils/build-stub-memory-provider';
import { buildStubMenuClaude } from '@atc/daemon/test-utils/build-stub-menu-claude';
import { startInProcessMCP } from '@atc/mcp/test-utils/start-in-process-mcp';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { buildTargetIdentity } from '@atc/store';
import { waitFor } from '@zgeoff/testing';
import { buildAgentAdapters } from '../packages/app/src/agents/build-agent-adapters';
import { SHIPPED_HARNESS_PLUGINS } from '../packages/app/src/plugins/shipped-harness-plugins';

async function setupTest() {
  const claude = buildStubMenuClaude();

  const daemon = await startTestDaemon({
    prefix: 'atc-menu-adapters-',
    options: () => {
      const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        agents: { codex: { bin: process.execPath }, grok: { bin: process.execPath } },
      });

      const adapters = buildAgentAdapters(config, buildMockHostServices()).flatMap((adapter) => {
        if (adapter.id === 'codex') {
          return [{ ...adapter, menuKeys: { up: 'k', down: 'j', confirm: '\n', cancel: null } }];
        }

        const { findMenu: _findMenu, ...withoutReader } = adapter;

        return [withoutReader];
      });

      return {
        adapters,
        targets: [
          buildMockExecutionTarget({
            id: LOCAL_TARGET.id,
            kind: LOCAL_TARGET.provider,
            identity: buildTargetIdentity(LOCAL_TARGET.provider, LOCAL_TARGET.options),
            provider: buildStubMemoryProvider({ kind: 'local-pty', onStart: claude.start }),
          }),
        ],
        menuTiming: {
          pollMs: 5,
          quietMs: 250,
          quietCapMs: 1250,
          moveMs: 375,
          settleMs: 500,
          stableMs: 50,
        },
      };
    },
  });

  const mcp = await startInProcessMCP({ socketPath: daemon.socketPath, build: daemon.build });

  const spawnMenu = async (agent: string) => {
    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      agent,
      cols: 80,
      rows: 24,
    });

    const session = String(getRecord(spawned, 'session')['id']);

    await waitFor(async () => {
      const screen = await daemon.client.sendRequest('session.screen', { session });

      expect(screen['text']).toInclude('Press enter');
    });

    return session;
  };

  return { claude, daemon, mcp, spawnMenu };
}

test('it moves the cursor and confirms with the keys the adapter names', async () => {
  const ctx = await setupTest();

  ctx.claude.load({
    menus: [
      {
        kind: 'numbered',
        style: 'codex',
        text: ['Would you like to run the following command?', '$ touch /tmp/demo-outside.txt'],
        options: ['Yes, go ahead', 'No, and explain'],
        keys: ['y', 'esc'],
      },
    ],
    moveKeys: { up: 'k', down: 'j', confirm: '\n' },
  });

  const session = await ctx.spawnMenu('codex');
  const read = await ctx.daemon.client.sendRequest('session.menu', { session });

  const menu = getRecord(read, 'menu');

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session,
    menuToken: menu['menuToken'],
    option: 2,
    label: 'No, and explain',
  });

  expect(chosen.structured).toStrictEqual({ pressed: 'enter', menu: null });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'j' },
    { key: '\n' },
    { picked: 'No, and explain' },
  ]);
});

test('it refuses a menu of an agent whose adapter reads none', async () => {
  const ctx = await setupTest();

  ctx.claude.load({
    menus: [
      {
        kind: 'numbered',
        style: 'codex',
        text: ['Would you like to run the following command?', '$ touch /tmp/demo-outside.txt'],
        options: ['Yes, go ahead', 'No, and explain'],
        keys: ['y', 'esc'],
      },
    ],
  });

  const session = await ctx.spawnMenu('grok');
  const read = await ctx.mcp.sendToolCall('atc_terminal_choose', { session });

  expect(read.isError).toBe(true);
  expect(read.text).toInclude('unsupported');
  expect(ctx.claude.log).toStrictEqual([]);
});
