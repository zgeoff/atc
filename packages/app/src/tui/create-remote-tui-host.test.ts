import { expect, onTestFinished, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCAL_TARGET, parseConfig } from '@atc/config';
import { resolvePaths } from '@atc/config/host';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getRecords } from '@atc/core/test-utils/get-records';
import { buildMockExecutionTarget } from '@atc/daemon/test-utils/build-mock-execution-target';
import { buildStubMemoryProvider } from '@atc/daemon/test-utils/build-stub-memory-provider';
import { buildStubMenuClaude } from '@atc/daemon/test-utils/build-stub-menu-claude';
import { createLocalPTYProvider } from '@atc/execution-local';
import { createStubExecutionProvider } from '@atc/execution-local/test-utils/create-stub-execution-provider';
import { buildMockLifecycleHost } from '@atc/lifecycle/test-utils/build-mock-lifecycle-host';
import { startInProcessMCP } from '@atc/mcp/test-utils/start-in-process-mcp';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockHostServices } from '@atc/plugin-api/test-utils/build-mock-host-services';
import { startStubLegacyDaemon } from '@atc/protocol/test-utils/start-stub-legacy-daemon';
import { PROTOCOL_V } from '@atc/protocol/wire';
import { buildTargetIdentity } from '@atc/store';
import { createSessionActionsHarness } from '@atc/tui/test-utils/create-session-actions-harness';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { SHIPPED_HARNESS_PLUGINS } from '../plugins/shipped-harness-plugins';
import { buildMockRemoteDaemon } from '../test-utils/build-mock-remote-daemon';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { buildRemoteListingCachePath } from './build-remote-listing-cache-path';
import { createRemoteTUIHost } from './create-remote-tui-host';

async function setupTest() {
  const claude = buildStubMenuClaude();

  const daemon = await startTestDaemon({
    prefix: 'atc-menu-choice-',
    options: () => {
      // The provider runs no binary, but the adapters refuse an agent whose
      // binary the host lacks, so each names one every host has.
      const config = parseConfig(SHIPPED_HARNESS_PLUGINS, {
        agents: {
          claude: { bin: process.execPath },
          codex: { bin: process.execPath },
          grok: { bin: process.execPath },
        },
      });

      // The stand-in draws in the daemon's own process, so no other process's
      // scheduling stretches its output. The quiet wait outlasts the scenarios'
      // hold and enter delay.
      const menuTiming = {
        pollMs: 5,
        quietMs: 250,
        quietCapMs: 1250,
        moveMs: 375,
        settleMs: 500,
        stableMs: 50,
      };

      return {
        adapters: buildAgentAdapters(config, buildMockHostServices()),
        targets: [
          buildMockExecutionTarget({
            id: LOCAL_TARGET.id,
            kind: LOCAL_TARGET.provider,
            identity: buildTargetIdentity(LOCAL_TARGET.provider, LOCAL_TARGET.options),
            provider: buildStubMemoryProvider({
              kind: 'local-pty',
              onStart: claude.start,
            }),
          }),
        ],
        menuTiming,
      };
    },
  });

  const mcp = await startInProcessMCP({
    socketPath: daemon.socketPath,
    build: daemon.build,
  });

  const spawnMenu = async (
    scenario: Parameters<typeof claude.load>[0],
    agent = 'claude',
    footer = 'Enter to confirm',
  ) => {
    claude.load(scenario);

    const spawned = await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      agent,
      cols: 80,
      rows: 24,
    });

    const session = String(getRecord(spawned, 'session')['id']);

    // The stand-in draws its footer last, so a screen that shows it holds the
    // whole menu and never a half-drawn one.
    await waitFor(async () => {
      const screen = await daemon.client.sendRequest('session.screen', {
        session,
      });

      expect(screen['text']).toInclude(footer);
    });

    const read = await daemon.client.sendRequest('session.menu', { session });

    return { session, menu: getRecord(read, 'menu') };
  };

  return { daemon, claude, mcp, spawnMenu };
}

test('it holds the one daemon the flag names, as the primary', () => {
  const host = createRemoteTUIHost(
    buildMockLifecycleHost(),
    buildMockRemoteDaemon({ name: 'box' }),
  );

  expect(host.daemons.map((daemon) => daemon.name)).toStrictEqual(['box']);
});

test("it keeps the daemon's listings in a cache of its own beside the local one", async () => {
  const temporaryDirectory = createTempDir('atc-remote-host-');
  const paths = resolvePaths({ HOME: temporaryDirectory.path });

  mkdirSync(paths.stateDir, { recursive: true });

  const host = createRemoteTUIHost(
    buildMockLifecycleHost({ paths }),
    buildMockRemoteDaemon({ name: 'box' }),
  );

  await host.daemons[0]?.listingCache.writeListing('github', {
    candidates: [],
    scope: 'acme',
    listedAt: 1,
  });

  expect(existsSync(buildRemoteListingCachePath(paths.listingCacheFile, 'box'))).toBeTrue();
  expect(existsSync(paths.listingCacheFile)).toBeFalse();
});

test('it boots the remote daemon with the build the invocation reads', () => {
  const temporaryDirectory = createTempDir('atc-remote-host-');
  const tokenFile = join(temporaryDirectory.path, 'box.token');

  writeFileSync(tokenFile, `${'a'.repeat(32)}\n`);

  // A daemon on another protocol refuses the hello and repeats the client's
  // build in its answer, so the answer shows the build the host sent.
  const legacy = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    { protocol: PROTOCOL_V + 1 },
  );

  invariant(legacy.port !== null, 'the stub daemon bound no TCP port');

  const host = createRemoteTUIHost(
    buildMockLifecycleHost({ invocation: { readBuild: () => 'atc/remote-host-test' } }),
    buildMockRemoteDaemon({
      name: 'box',
      host: '127.0.0.1',
      port: legacy.port,
      token: { kind: 'file', path: tokenFile },
      principal: 'laptop',
    }),
  );

  expect(host.daemons[0]?.bootDaemon()).rejects.toThrow(
    `The daemon answered: atc/remote-host-test speaks protocol v${PROTOCOL_V}`,
  );
});

test('it reads the text and options of the menu a session waits on', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'numbered',
        text: ['Bash command', '', '  rm -rf build', '', 'Do you want to proceed?'],
        options: ['Yes', "Yes, and don't ask again for rm commands", 'No'],
      },
    ],
  });

  expect(shown.menu).toStrictEqual({
    text: 'Bash command\n\n  rm -rf build\n\nDo you want to proceed?',
    options: [
      { option: 1, printed: 1, label: 'Yes', checked: null, highlighted: true },
      {
        option: 2,
        printed: 2,
        label: "Yes, and don't ask again for rm commands",
        checked: null,
        highlighted: false,
      },
      { option: 3, printed: 3, label: 'No', checked: null, highlighted: false },
    ],
    menuToken: expect.stringMatching(/^[0-9a-f]{16}$/u),
  });
});

test('it reads the boxes and the enable item of the new MCP servers menu', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['2 new MCP servers found in this project', '', 'Select any you wish to enable.'],
        options: ['kettle-notes', 'quarry-files'],
        checked: [true, false],
        submit: 'Enable selected',
      },
    ],
  });

  expect(shown.menu['options']).toStrictEqual([
    { option: 1, label: 'kettle-notes', checked: true, highlighted: true },
    { option: 2, label: 'quarry-files', checked: false, highlighted: false },
    { option: 3, label: 'Enable selected', checked: null, highlighted: false },
  ]);
});

test('it picks the option a choice gives with its expected label', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'numbered',
        text: ['Do you want to proceed?'],
        options: ['Yes', 'Yes, and keep allowing reads', 'No', 'Not now'],
      },
    ],
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 3,
    label: 'No',
  });

  expect(chosen).toStrictEqual({ pressed: 'enter', menu: null });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'down' },
    { key: 'down' },
    { key: 'enter' },
    { picked: 'No' },
  ]);
});

test('it moves the cursor up to an option above it', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'plain',
        text: ['Pick a colour'],
        options: ['Amber', 'Teal', 'Plum'],
        cursor: 2,
      },
    ],
  });

  await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'Amber',
  });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'up' },
    { key: 'up' },
    { key: 'enter' },
    { picked: 'Amber' },
  ]);
});

test('it ticks a box and returns the menu with its new token', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['2 new MCP servers found in this project'],
        options: ['kettle-notes', 'quarry-files'],
        checked: [true, true],
        submit: 'Enable selected',
      },
    ],
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 2,
    label: 'quarry-files',
  });

  expect(chosen).toStrictEqual({
    pressed: 'enter',
    menu: {
      text: '2 new MCP servers found in this project',
      options: [
        { option: 1, label: 'kettle-notes', checked: true, highlighted: false },
        { option: 2, label: 'quarry-files', checked: false, highlighted: true },
        {
          option: 3,
          label: 'Enable selected',
          checked: null,
          highlighted: false,
        },
      ],
      menuToken: expect.toBeString(),
    },
  });

  expect(getRecord(chosen, 'menu')['menuToken']).not.toBe(shown.menu['menuToken']);
});

test('it returns the menu as Enter leaves it when Enter lands well after the cursor moves', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['2 new MCP servers found in this project'],
        options: ['kettle-notes', 'quarry-files'],
        checked: [true, false],
        submit: 'Enable selected',
      },
    ],
    enterDelayMs: 150,
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 2,
    label: 'quarry-files',
  });

  expect(chosen).toStrictEqual({
    pressed: 'enter',
    menu: {
      text: '2 new MCP servers found in this project',
      options: [
        { option: 1, label: 'kettle-notes', checked: true, highlighted: false },
        { option: 2, label: 'quarry-files', checked: true, highlighted: true },
        {
          option: 3,
          label: 'Enable selected',
          checked: null,
          highlighted: false,
        },
      ],
      menuToken: expect.toBeString(),
    },
  });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'down' },
    { key: 'enter' },
    { toggled: 'quarry-files', checked: true },
  ]);
});

test('it confirms the boxes ticked when a choice picks the enable item', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['2 new MCP servers found in this project'],
        options: ['kettle-notes', 'quarry-files'],
        checked: [true, false],
        submit: 'Enable selected',
      },
    ],
  });

  await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 3,
    label: 'Enable selected',
  });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'down' },
    { key: 'down' },
    { key: 'enter' },
    { enabled: ['kettle-notes'] },
  ]);
});

test('it reads every option of a list longer than the screen shows, and puts the cursor back', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['8 new MCP servers found in this project'],
        options: [
          'kettle-notes',
          'orchard-search',
          'quarry-files',
          'lantern-docs',
          'meadow-index',
          'willow-cache',
          'harbor-queue',
          'ember-metrics',
        ],
        checked: [true, true, true, true, true, true, true, true],
        submit: 'Enable selected',
        window: 5,
      },
    ],
  });

  expect(shown.menu['options']).toStrictEqual([
    { option: 1, label: 'kettle-notes', checked: true, highlighted: true },
    { option: 2, label: 'orchard-search', checked: true, highlighted: false },
    { option: 3, label: 'quarry-files', checked: true, highlighted: false },
    { option: 4, label: 'lantern-docs', checked: true, highlighted: false },
    { option: 5, label: 'meadow-index', checked: true, highlighted: false },
    { option: 6, label: 'willow-cache', checked: true, highlighted: false },
    { option: 7, label: 'harbor-queue', checked: true, highlighted: false },
    { option: 8, label: 'ember-metrics', checked: true, highlighted: false },
    { option: 9, label: 'Enable selected', checked: null, highlighted: false },
  ]);

  expect(ctx.claude.log).not.toBeEmpty();

  expect(ctx.claude.log).toSatisfyAll(
    (entry: unknown) =>
      JSON.stringify(entry) === '{"key":"up"}' || JSON.stringify(entry) === '{"key":"down"}',
  );
});

test('it reads every option of a long list whose cursor hides the mark of options below', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['7 new MCP servers found in this project'],
        options: [
          'kettle-notes',
          'orchard-search',
          'quarry-files',
          'lantern-docs',
          'meadow-index',
          'willow-cache',
          'harbor-queue',
        ],
        checked: [true, true, true, true, true, true, true],
        submit: 'Enable selected',
        cursor: 4,
        window: 5,
      },
    ],
  });

  expect(shown.menu['options']).toStrictEqual([
    { option: 1, label: 'kettle-notes', checked: true, highlighted: false },
    { option: 2, label: 'orchard-search', checked: true, highlighted: false },
    { option: 3, label: 'quarry-files', checked: true, highlighted: false },
    { option: 4, label: 'lantern-docs', checked: true, highlighted: false },
    { option: 5, label: 'meadow-index', checked: true, highlighted: true },
    { option: 6, label: 'willow-cache', checked: true, highlighted: false },
    { option: 7, label: 'harbor-queue', checked: true, highlighted: false },
    { option: 8, label: 'Enable selected', checked: null, highlighted: false },
  ]);
});

test('it refuses to read a list whose window shows one row at a time', async () => {
  const ctx = await setupTest();

  const shown = await ctx
    .spawnMenu({
      menus: [
        {
          kind: 'boxes',
          text: ['3 new MCP servers found in this project'],
          options: ['kettle-notes', 'orchard-search', 'quarry-files'],
          checked: [true, true, true],
          submit: 'Enable selected',
          cursor: 3,
          window: 1,
        },
      ],
    })
    .catch((error: unknown) => error);

  expect(shown).toMatchObject({ code: 'menu_busy' });
});

test('it reads a long list it has read whole before without pressing a key', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['6 new MCP servers found in this project'],
        options: [
          'kettle-notes',
          'orchard-search',
          'quarry-files',
          'lantern-docs',
          'meadow-index',
          'willow-cache',
        ],
        checked: [true, true, true, true, true, true],
        submit: 'Enable selected',
        window: 5,
      },
    ],
  });

  const keys = ctx.claude.log.length;

  const read = await ctx.daemon.client.sendRequest('session.menu', {
    session: shown.session,
  });

  expect(getRecord(read, 'menu')).toStrictEqual(shown.menu);
  expect(ctx.claude.log).toHaveLength(keys);
});

test('it picks the last option of a list longer than the screen by its number and label', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['8 new MCP servers found in this project'],
        options: [
          'kettle-notes',
          'orchard-search',
          'quarry-files',
          'lantern-docs',
          'meadow-index',
          'willow-cache',
          'harbor-queue',
          'ember-metrics',
        ],
        checked: [true, false, true, true, false, true, true, true],
        submit: 'Enable selected',
        window: 5,
      },
    ],
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 9,
    label: 'Enable selected',
  });

  expect(chosen).toStrictEqual({ pressed: 'enter', menu: null });

  expect(ctx.claude.log.slice(-2)).toStrictEqual([
    { key: 'enter' },
    {
      enabled: [
        'kettle-notes',
        'quarry-files',
        'lantern-docs',
        'willow-cache',
        'harbor-queue',
        'ember-metrics',
      ],
    },
  ]);
});

test('it ticks a box below the screen and returns the whole list with its new token', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['7 new MCP servers found in this project'],
        options: [
          'kettle-notes',
          'orchard-search',
          'quarry-files',
          'lantern-docs',
          'meadow-index',
          'willow-cache',
          'harbor-queue',
        ],
        checked: [true, true, true, true, true, true, true],
        submit: 'Enable selected',
        window: 5,
      },
    ],
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 7,
    label: 'harbor-queue',
  });

  expect(chosen).toStrictEqual({
    pressed: 'enter',
    menu: {
      text: '7 new MCP servers found in this project',
      options: [
        { option: 1, label: 'kettle-notes', checked: true, highlighted: false },
        {
          option: 2,
          label: 'orchard-search',
          checked: true,
          highlighted: false,
        },
        { option: 3, label: 'quarry-files', checked: true, highlighted: false },
        { option: 4, label: 'lantern-docs', checked: true, highlighted: false },
        { option: 5, label: 'meadow-index', checked: true, highlighted: false },
        { option: 6, label: 'willow-cache', checked: true, highlighted: false },
        { option: 7, label: 'harbor-queue', checked: false, highlighted: true },
        {
          option: 8,
          label: 'Enable selected',
          checked: null,
          highlighted: false,
        },
      ],
      menuToken: expect.toBeString(),
    },
  });

  expect(getRecord(chosen, 'menu')['menuToken']).not.toBe(shown.menu['menuToken']);
});

test('it returns the whole of a long menu a choice opens, with a token the next choice takes', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'numbered',
        text: ['Do you trust this folder?'],
        options: ['Yes', 'No'],
      },
      {
        kind: 'boxes',
        text: ['6 new MCP servers found in this project'],
        options: [
          'kettle-notes',
          'orchard-search',
          'quarry-files',
          'lantern-docs',
          'meadow-index',
          'willow-cache',
        ],
        checked: [true, true, true, true, true, false],
        submit: 'Enable selected',
        window: 3,
      },
    ],
    pickOpensNext: true,
  });

  const opened = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'Yes',
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: getRecord(opened, 'menu')['menuToken'],
    option: 7,
    label: 'Enable selected',
  });

  expect(chosen).toStrictEqual({ pressed: 'enter', menu: null });

  expect(ctx.claude.log.at(-1)).toStrictEqual({
    enabled: ['kettle-notes', 'orchard-search', 'quarry-files', 'lantern-docs', 'meadow-index'],
  });
});

test('it returns the menu the screen shows, marked partial, when the read of the menu a choice opens fails after moving the cursor', async () => {
  const ctx = await setupTest();

  // Six rows with one label scroll the window without a change atc can see,
  // so the read's down arrow from the fifth row seems ignored.
  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'numbered',
        text: ['Do you trust this folder?'],
        options: ['Yes', 'No'],
      },
      {
        kind: 'plain',
        text: ['Pick a mirror for the parcel index'],
        options: [
          'harbor-mirror',
          'harbor-mirror',
          'harbor-mirror',
          'harbor-mirror',
          'harbor-mirror',
          'harbor-mirror',
        ],
        window: 5,
      },
    ],
    pickOpensNext: true,
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'Yes',
  });

  const screen = await ctx.daemon.client.sendRequest('session.screen', {
    session: shown.session,
  });

  expect(chosen).toStrictEqual({
    pressed: 'enter',
    partial: true,
    menu: {
      text: 'Pick a mirror for the parcel index',
      options: [
        {
          option: 1,
          label: 'harbor-mirror',
          checked: null,
          highlighted: false,
        },
        {
          option: 2,
          label: 'harbor-mirror',
          checked: null,
          highlighted: false,
        },
        {
          option: 3,
          label: 'harbor-mirror',
          checked: null,
          highlighted: false,
        },
        {
          option: 4,
          label: 'harbor-mirror',
          checked: null,
          highlighted: false,
        },
        { option: 5, label: 'harbor-mirror', checked: null, highlighted: true },
      ],
      menuToken: expect.toBeString(),
    },
  });

  expect(String(screen['text']).split('\n').slice(3, 8)).toStrictEqual([
    ' ↑ harbor-mirror',
    '   harbor-mirror',
    '   harbor-mirror',
    '   harbor-mirror',
    ' ❯ harbor-mirror',
  ]);
});

test('it reads afresh a long list that Enter opens with the same text and rows in view', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'plain',
        text: ['Pick a colour'],
        options: ['Amber', 'Teal', 'Plum', 'Coral', 'Slate'],
        window: 3,
      },
      {
        kind: 'plain',
        text: ['Pick a colour'],
        options: ['Amber', 'Teal', 'Plum', 'Ochre', 'Sage', 'Indigo'],
        window: 3,
      },
    ],
    pickOpensNext: true,
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'Amber',
  });

  expect(getRecord(chosen, 'menu')['options']).toStrictEqual([
    { option: 1, label: 'Amber', checked: null, highlighted: true },
    { option: 2, label: 'Teal', checked: null, highlighted: false },
    { option: 3, label: 'Plum', checked: null, highlighted: false },
    { option: 4, label: 'Ochre', checked: null, highlighted: false },
    { option: 5, label: 'Sage', checked: null, highlighted: false },
    { option: 6, label: 'Indigo', checked: null, highlighted: false },
  ]);
});

test('it reads afresh a long list after input from outside a menu read or choice', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'plain',
        text: ['Pick a colour'],
        options: ['Amber', 'Teal', 'Plum', 'Coral', 'Slate'],
        window: 3,
      },
      {
        kind: 'plain',
        text: ['Pick a colour'],
        options: ['Amber', 'Teal', 'Plum', 'Ochre', 'Sage', 'Indigo'],
        window: 3,
      },
    ],
  });

  await ctx.daemon.client.sendRequest('session.input', {
    session: shown.session,
    data: 'x',
  });

  await waitFor(() => {
    expect(ctx.claude.log.at(-1)).toStrictEqual({ key: 'x' });
  });

  await ctx.claude.switchMenu();

  const read = await ctx.daemon.client.sendRequest('session.menu', {
    session: shown.session,
  });

  expect(getRecord(read, 'menu')['options']).toStrictEqual([
    { option: 1, label: 'Amber', checked: null, highlighted: true },
    { option: 2, label: 'Teal', checked: null, highlighted: false },
    { option: 3, label: 'Plum', checked: null, highlighted: false },
    { option: 4, label: 'Ochre', checked: null, highlighted: false },
    { option: 5, label: 'Sage', checked: null, highlighted: false },
    { option: 6, label: 'Indigo', checked: null, highlighted: false },
  ]);
});

test('it reads afresh a long menu that opens again with the same text after closing', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'plain',
        text: ['Pick a colour'],
        options: ['Amber', 'Teal', 'Plum', 'Coral', 'Slate'],
        window: 3,
      },
      {
        kind: 'plain',
        text: ['Pick a colour'],
        options: ['Amber', 'Teal', 'Plum', 'Ochre', 'Sage', 'Indigo'],
        window: 3,
      },
    ],
  });

  await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'Amber',
  });

  await ctx.claude.switchMenu();

  await waitFor(async () => {
    const screen = await ctx.daemon.client.sendRequest('session.screen', {
      session: shown.session,
    });

    expect(screen['text']).toInclude('Enter to confirm');
  });

  const read = await ctx.daemon.client.sendRequest('session.menu', {
    session: shown.session,
  });

  expect(getRecord(read, 'menu')['options']).toStrictEqual([
    { option: 1, label: 'Amber', checked: null, highlighted: true },
    { option: 2, label: 'Teal', checked: null, highlighted: false },
    { option: 3, label: 'Plum', checked: null, highlighted: false },
    { option: 4, label: 'Ochre', checked: null, highlighted: false },
    { option: 5, label: 'Sage', checked: null, highlighted: false },
    { option: 6, label: 'Indigo', checked: null, highlighted: false },
  ]);
});

test('it refuses a label that differs from the option and sends nothing', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'numbered',
        text: ['Do you want to proceed?'],
        options: ['Yes', 'No'],
      },
    ],
  });

  const chosen = ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 2,
    label: 'Yes',
  });

  expect(chosen).rejects.toMatchObject({ code: 'menu_label_mismatch' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it refuses an option the menu does not have and sends nothing', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'numbered',
        text: ['Do you want to proceed?'],
        options: ['Yes', 'No'],
      },
    ],
  });

  const chosen = ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 5,
    label: 'No',
  });

  expect(chosen).rejects.toMatchObject({ code: 'menu_label_mismatch' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it refuses a choice on a menu that changed since the read and sends nothing', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'numbered',
        text: ['Trust this folder?'],
        options: ['No, exit', 'Yes'],
      },
      {
        kind: 'numbered',
        text: ['Allow external imports?'],
        options: ['No, exit', 'Yes'],
      },
    ],
  });

  await ctx.claude.switchMenu();

  await waitFor(async () => {
    const answer = await ctx.daemon.client.sendRequest('session.menu', {
      session: shown.session,
    });

    expect(getRecord(answer, 'menu')['text']).toBe('Allow external imports?');
  });

  const chosen = ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 2,
    label: 'Yes',
  });

  expect(chosen).rejects.toMatchObject({ code: 'menu_changed' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it dismisses the menu on Escape', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'boxes',
        text: ['2 new MCP servers found in this project'],
        options: ['kettle-notes', 'quarry-files'],
        checked: [true, true],
        submit: 'Enable selected',
      },
    ],
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    key: 'escape',
  });

  expect(chosen).toStrictEqual({ pressed: 'escape', menu: null });
  expect(ctx.claude.log).toStrictEqual([{ key: 'escape' }, { dismissed: true }]);
});

test('it refuses Escape on a menu that changed since the read and sends nothing', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      { kind: 'plain', text: ['Pick a colour'], options: ['Amber', 'Teal'] },
      { kind: 'plain', text: ['Pick a shape'], options: ['Circle', 'Square'] },
    ],
  });

  await ctx.claude.switchMenu();

  await waitFor(async () => {
    const answer = await ctx.daemon.client.sendRequest('session.menu', {
      session: shown.session,
    });

    expect(getRecord(answer, 'menu')['text']).toBe('Pick a shape');
  });

  const chosen = ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    key: 'escape',
  });

  expect(chosen).rejects.toMatchObject({ code: 'menu_changed' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it waits out the hold of a menu that has just opened before it picks', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'plain',
        text: ['Trust this folder?'],
        options: ['No, exit', 'Yes'],
      },
    ],
    holdMs: 150,
  });

  const chosen = await ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 2,
    label: 'Yes',
  });

  expect(chosen).toStrictEqual({ pressed: 'enter', menu: null });
  expect(ctx.claude.log).toStrictEqual([{ key: 'down' }, { key: 'enter' }, { picked: 'Yes' }]);
});

test('it refuses a choice of the option under the cursor once the session exits during the quiet wait', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'plain',
        text: ['Trust this folder?'],
        options: ['No, exit', 'Yes'],
      },
    ],
  });

  const chosen = ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'No, exit',
  });

  // The daemon starts each request in the order it reads them, so the choice
  // is in its quiet wait once a later request has its answer.
  await ctx.daemon.client.sendRequest('session.get', {
    session: shown.session,
  });

  ctx.claude.exit();

  expect(chosen).rejects.toMatchObject({ code: 'session_dead' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it refuses Escape once the session exits during the quiet wait', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu({
    menus: [
      {
        kind: 'plain',
        text: ['Trust this folder?'],
        options: ['No, exit', 'Yes'],
      },
    ],
  });

  const chosen = ctx.daemon.client.sendRequest('session.choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    key: 'escape',
  });

  // The daemon starts each request in the order it reads them, so the choice
  // is in its quiet wait once a later request has its answer.
  await ctx.daemon.client.sendRequest('session.get', {
    session: shown.session,
  });

  ctx.claude.exit();

  expect(chosen).rejects.toMatchObject({ code: 'session_dead' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it reads a Codex permission prompt through atc_terminal_choose', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'codex',
          text: ['Would you like to run the following command?', '$ touch /tmp/demo-outside.txt'],
          options: [
            'Yes, go ahead',
            'Yes, and remember this for touch commands',
            'No, and explain',
          ],
          keys: ['y', 'p', 'esc'],
        },
      ],
    },
    'codex',
    'Press enter',
  );

  const read = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
  });

  expect(shown.menu).toStrictEqual({
    text: 'Would you like to run the following command?\n$ touch /tmp/demo-outside.txt',
    options: [
      {
        option: 1,
        printed: 1,
        label: 'Yes, go ahead',
        checked: null,
        highlighted: true,
      },
      {
        option: 2,
        printed: 2,
        label: 'Yes, and remember this for touch commands',
        checked: null,
        highlighted: false,
      },
      {
        option: 3,
        printed: 3,
        label: 'No, and explain',
        checked: null,
        highlighted: false,
      },
    ],
    menuToken: expect.stringMatching(/^[0-9a-f]{16}$/u),
  });

  expect(read.structured).toStrictEqual({ menu: shown.menu });
});

test('it answers a Codex permission prompt with the arrow keys and Enter', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'codex',
          text: ['Would you like to run the following command?', '$ touch /tmp/demo-outside.txt'],
          options: [
            'Yes, go ahead',
            'Yes, and remember this for touch commands',
            'No, and explain',
          ],
          keys: ['y', 'p', 'esc'],
        },
      ],
    },
    'codex',
    'Press enter',
  );

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 3,
    label: 'No, and explain',
  });

  expect(chosen.structured).toStrictEqual({ pressed: 'enter', menu: null });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'down' },
    { key: 'down' },
    { key: 'enter' },
    { picked: 'No, and explain' },
  ]);
});

test('it dismisses a Codex permission prompt on Escape', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'codex',
          text: ['Would you like to run the following command?', '$ touch /tmp/demo-outside.txt'],
          options: [
            'Yes, go ahead',
            'Yes, and remember this for touch commands',
            'No, and explain',
          ],
          keys: ['y', 'p', 'esc'],
        },
      ],
    },
    'codex',
    'Press enter',
  );

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    key: 'escape',
  });

  expect(chosen.structured).toStrictEqual({ pressed: 'escape', menu: null });
  expect(ctx.claude.log).toStrictEqual([{ key: 'escape' }, { dismissed: true }]);
});

test('it refuses a choice on a Codex approval the session is no longer blocked on and sends nothing', async () => {
  const ctx = await setupTest();

  const approval = {
    kind: 'numbered',
    style: 'codex',
    text: ['Would you like to run the following command?', '$ touch /tmp/demo-outside.txt'],
    options: ['Yes, go ahead', 'No, and explain'],
    keys: ['y', 'esc'],
  } as const;

  const shown = await ctx.spawnMenu(
    { menus: [approval, { ...approval, status: 'idle' }] },
    'codex',
    'Press enter',
  );

  await ctx.claude.switchMenu();

  await waitFor(async () => {
    const got = await ctx.daemon.client.sendRequest('session.get', {
      session: shown.session,
    });

    expect(getRecord(got, 'session')['state']).toBe('idle');
  });

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 2,
    label: 'No, and explain',
  });

  expect(chosen.structured).toMatchObject({ code: 'menu_changed' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it reads no menu on a Codex session that is not blocked, though its screen shows an approval', async () => {
  const ctx = await setupTest();

  const approval = {
    kind: 'numbered',
    style: 'codex',
    text: ['Would you like to run the following command?', '$ touch /tmp/demo-outside.txt'],
    options: ['Yes, go ahead', 'No, and explain'],
    keys: ['y', 'esc'],
  } as const;

  const shown = await ctx.spawnMenu(
    { menus: [approval, { ...approval, status: 'idle' }] },
    'codex',
    'Press enter',
  );

  await ctx.claude.switchMenu();

  await waitFor(async () => {
    const got = await ctx.daemon.client.sendRequest('session.get', {
      session: shown.session,
    });

    expect(getRecord(got, 'session')['state']).toBe('idle');
  });

  const read = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
  });

  expect(read.structured).toStrictEqual({ menu: null });
});

test('it reads a Grok permission prompt with its cursor on the second option', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'grok',
          text: ['Allow Edit to /home/dev/demo/notes.txt?'],
          options: [
            'Yes, allow edits in demo/ until this run ends',
            'Yes, apply it',
            'No, decline and add a note',
            'Yes, and stop asking for every tool (blanket mode)',
          ],
          cursor: 1,
        },
      ],
    },
    'grok',
    'Esc:scrollback',
  );

  const read = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
  });

  expect(read.structured).toStrictEqual({ menu: shown.menu });

  expect(shown.menu).toStrictEqual({
    text: 'Allow Edit to /home/dev/demo/notes.txt?',
    options: [
      {
        option: 1,
        printed: 2,
        label: 'Yes, allow edits in demo/ until this run ends',
        checked: null,
        highlighted: false,
      },
      {
        option: 2,
        printed: 3,
        label: 'Yes, apply it',
        checked: null,
        highlighted: true,
      },
      {
        option: 3,
        printed: 4,
        label: 'No, decline and add a note',
        checked: null,
        highlighted: false,
      },
      {
        option: 4,
        label: 'Yes, and stop asking for every tool (blanket mode)',
        checked: null,
        highlighted: false,
      },
    ],
    menuToken: expect.stringMatching(/^[0-9a-f]{16}$/u),
  });
});

test('it answers a Grok permission prompt by moving onto its option with no number', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'grok',
          text: ['Allow Edit to /home/dev/demo/notes.txt?'],
          options: [
            'Yes, allow edits in demo/ until this run ends',
            'Yes, apply it',
            'No, decline and add a note',
            'Yes, and stop asking for every tool (blanket mode)',
          ],
          cursor: 1,
        },
      ],
    },
    'grok',
    'Esc:scrollback',
  );

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 4,
    label: 'Yes, and stop asking for every tool (blanket mode)',
  });

  expect(chosen.structured).toStrictEqual({ pressed: 'enter', menu: null });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'down' },
    { key: 'down' },
    { key: 'enter' },
    { picked: 'Yes, and stop asking for every tool (blanket mode)' },
  ]);
});

test('it answers a Grok permission prompt by moving up to its first option', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'grok',
          text: ['Allow Edit to /home/dev/demo/notes.txt?'],
          options: [
            'Yes, allow edits in demo/ until this run ends',
            'Yes, apply it',
            'No, decline and add a note',
            'Yes, and stop asking for every tool (blanket mode)',
          ],
          cursor: 1,
        },
      ],
    },
    'grok',
    'Esc:scrollback',
  );

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'Yes, allow edits in demo/ until this run ends',
  });

  expect(chosen.structured).toStrictEqual({ pressed: 'enter', menu: null });

  expect(ctx.claude.log).toStrictEqual([
    { key: 'up' },
    { key: 'enter' },
    { picked: 'Yes, allow edits in demo/ until this run ends' },
  ]);
});

test('it refuses Escape on a Grok menu and sends nothing', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'grok',
          text: ['Allow Edit to /home/dev/demo/notes.txt?'],
          options: [
            'Yes, allow edits in demo/ until this run ends',
            'Yes, apply it',
            'No, decline and add a note',
            'Yes, and stop asking for every tool (blanket mode)',
          ],
          cursor: 1,
        },
      ],
    },
    'grok',
    'Esc:scrollback',
  );

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    key: 'escape',
  });

  expect(chosen.isError).toBe(true);
  expect(chosen.text).toInclude('unsupported');
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it refuses Escape on a Grok menu with menu_changed when the token is from an earlier menu', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'numbered',
          style: 'grok',
          text: ['Allow Edit to /home/dev/demo/notes.txt?'],
          options: ['Yes, apply it', 'No, decline and add a note'],
          cursor: 0,
        },
      ],
    },
    'grok',
    'Esc:scrollback',
  );

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: '0000000000000000',
    key: 'escape',
  });

  expect(chosen.isError).toBe(true);
  expect(chosen.structured).toMatchObject({ code: 'menu_changed' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it refuses a choice on a Grok prompt the session is no longer blocked on and sends nothing', async () => {
  const ctx = await setupTest();

  const prompt = {
    kind: 'numbered',
    style: 'grok',
    text: ['Allow Edit to /home/dev/demo/notes.txt?'],
    options: ['Yes, apply it', 'No, decline and add a note'],
    cursor: 0,
  } as const;

  const shown = await ctx.spawnMenu(
    { menus: [prompt, { ...prompt, status: 'idle' }] },
    'grok',
    'Esc:scrollback',
  );

  await ctx.claude.switchMenu();

  await waitFor(async () => {
    const got = await ctx.daemon.client.sendRequest('session.get', {
      session: shown.session,
    });

    expect(getRecord(got, 'session')['state']).toBe('idle');
  });

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 2,
    label: 'No, decline and add a note',
  });

  expect(chosen.structured).toMatchObject({ code: 'menu_changed' });

  const dismissed = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    key: 'escape',
  });

  expect(dismissed.structured).toMatchObject({ code: 'menu_changed' });
  expect(ctx.claude.log).toStrictEqual([]);
});

test('it reads no menu on a Grok session that is not blocked, though its screen shows a prompt', async () => {
  const ctx = await setupTest();

  const prompt = {
    kind: 'numbered',
    style: 'grok',
    text: ['Allow Edit to /home/dev/demo/notes.txt?'],
    options: ['Yes, apply it', 'No, decline and add a note'],
    cursor: 0,
  } as const;

  const shown = await ctx.spawnMenu(
    { menus: [prompt, { ...prompt, status: 'idle' }] },
    'grok',
    'Esc:scrollback',
  );

  await ctx.claude.switchMenu();

  await waitFor(async () => {
    const got = await ctx.daemon.client.sendRequest('session.get', {
      session: shown.session,
    });

    expect(getRecord(got, 'session')['state']).toBe('idle');
  });

  const read = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
  });

  expect(read.structured).toStrictEqual({ menu: null });
});

test('it reads the folder-trust dialog of Grok as options with no cursor', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'plain',
          style: 'grok-trust',
          text: [
            'Do you trust the contents of this directory?',
            '/home/dev/demo',
            '',
            'Grok Build may run or modify contents in this directory,',
            'posing security risks.',
          ],
          options: ['Yes, proceed', 'No, quit'],
          keys: ['y', 'n'],
        },
      ],
    },
    'grok',
    'Grok Build',
  );

  const read = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
  });

  expect(read.structured).toStrictEqual({ menu: shown.menu });

  expect(shown.menu).toStrictEqual({
    text: [
      'Do you trust the contents of this directory?',
      '/home/dev/demo',
      '',
      'Grok Build may run or modify contents in this directory,',
      'posing security risks.',
    ].join('\n'),
    options: [
      { option: 1, label: 'Yes, proceed', checked: null, highlighted: false },
      { option: 2, label: 'No, quit', checked: null, highlighted: false },
    ],
    menuToken: expect.stringMatching(/^[0-9a-f]{16}$/u),
  });
});

test('it answers the folder-trust dialog of Grok with the key of the option', async () => {
  const ctx = await setupTest();

  const shown = await ctx.spawnMenu(
    {
      menus: [
        {
          kind: 'plain',
          style: 'grok-trust',
          text: [
            'Do you trust the contents of this directory?',
            '/home/dev/demo',
            '',
            'Grok Build may run or modify contents in this directory,',
            'posing security risks.',
          ],
          options: ['Yes, proceed', 'No, quit'],
          keys: ['y', 'n'],
        },
      ],
    },
    'grok',
    'Grok Build',
  );

  const chosen = await ctx.mcp.sendToolCall('atc_terminal_choose', {
    session: shown.session,
    menuToken: shown.menu['menuToken'],
    option: 1,
    label: 'Yes, proceed',
  });

  expect(chosen.structured).toStrictEqual({ pressed: 'y', menu: null });
  expect(ctx.claude.log).toStrictEqual([{ key: 'y' }, { picked: 'Yes, proceed' }]);
});

test('it moves the cursor and confirms with the keys the adapter names', async () => {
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

  const ctx = await { claude, daemon, mcp, spawnMenu };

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

  const ctx = await { claude, daemon, mcp, spawnMenu };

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

test('#sendEnd shows the kept folder and its reasons when the forget keeps the workspace', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const git = await createGitFixture({ prefix: 'atc-tui-forget-' });

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: join(git.directory, 'orchard-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const session = getRecord(spawned, 'session');

  writeFileSync(join(String(session['cwd']), 'harvest-plan.md'), '# pick the pears first\n');

  await ctx.client.sendRequest('session.kill', { session: session['id'] });
  await ctx.actions.sendEnd({ daemon: null, id: String(session['id']) }, false);

  expect(ctx.overlay.notice).toBe('kept orchard-main: 1 uncommitted or untracked path');
});

test("#sendEnd ends a sub-session on its parent's machine at once, asking no machine question", async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };
  const base = { target: 'remote-vm', cwd: ctx.directory, cols: 80, rows: 24 };

  const parent = await ctx.client.sendRequest('session.spawn', base);

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await ctx.client.sendRequest('session.spawn', { ...base, parent: parentID });

  const childID = String(getRecord(child, 'session')['id']);

  await ctx.actions.sendEnd({ daemon: null, id: childID }, false);

  const listed = await ctx.client.sendRequest('session.list');

  expect({
    confirm: ctx.service.getSnapshot().value.confirm,
    destroyed: ctx.remote.destroyed,
    left: getRecords(listed, 'sessions').map((session) => session['id']),
  }).toStrictEqual({ confirm: 'none', destroyed: [], left: [parentID] });
});

test('#sendEnd ends a sub-session of a pinned parent, and keeps the parent', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };
  const base = { target: 'local', cwd: ctx.directory, cols: 80, rows: 24 };

  const parent = await ctx.client.sendRequest('session.spawn', base);

  const parentID = String(getRecord(parent, 'session')['id']);

  const child = await ctx.client.sendRequest('session.spawn', { ...base, parent: parentID });

  const childID = String(getRecord(child, 'session')['id']);

  await ctx.client.sendRequest('session.update', { session: parentID, pinned: true });
  await ctx.actions.sendEnd({ daemon: null, id: childID }, false);

  const listed = await ctx.client.sendRequest('session.list');

  expect({
    notice: ctx.overlay.notice,
    left: getRecords(listed, 'sessions').map((session) => session['id']),
  }).toStrictEqual({ notice: null, left: [parentID] });
});

test('#sendKill keeps a session in the fleet when it exited before the kill arrived', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id, stopOnly: true });
  await ctx.actions.sendKill({ daemon: null, id });

  const listed = await ctx.client.sendRequest('session.list');

  expect(getRecords(listed, 'sessions').map((session) => session['id'])).toStrictEqual([id]);
});

test('#sendEnd shows no notice when the forget removes the workspace', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const git = await createGitFixture({ prefix: 'atc-tui-forget-' });

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: join(git.directory, 'orchard-main'),
    workspace: { kind: 'git', url: `file://${git.upstream}`, ref: 'main' },
    cols: 80,
    rows: 24,
  });

  const id = getRecord(spawned, 'session')['id'];

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id: String(id) }, false);

  expect(ctx.overlay.notice).toBeNull();
});

test('#sendEnd stops a live session and removes it from the fleet', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.actions.sendEnd({ daemon: null, id }, false);

  expect({
    notice: ctx.overlay.notice,
    listed: await ctx.client.sendRequest('session.list'),
  }).toStrictEqual({ notice: null, listed: { sessions: [] } });
});

test('#sendEnd ends a pinned session', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'local',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.update', { session: id, pinned: true });
  await ctx.actions.sendEnd({ daemon: null, id }, false);

  expect({
    notice: ctx.overlay.notice,
    listed: await ctx.client.sendRequest('session.list'),
  }).toStrictEqual({ notice: null, listed: { sessions: [] } });
});

test('#sendEnd asks once more when the forget destroys the host, and destroys nothing yet', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'remote-vm',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id }, false);

  expect({
    confirmKey: ctx.service.getSnapshot().context.confirmKey,
    destroyed: ctx.remote.destroyed,
  }).toStrictEqual({ confirmKey: { daemon: null, id }, destroyed: [] });
});

test('#sendEnd hands the offered token back and forgets the session with its host', async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'remote-vm',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id }, true);

  expect({
    notice: ctx.overlay.notice,
    listed: await ctx.client.sendRequest('session.list'),
  }).toStrictEqual({ notice: null, listed: { sessions: [] } });
});

test("#sendEnd shows the daemon's refusal when the host destroy fails", async () => {
  const remote = createStubExecutionProvider({
    kind: 'remote-vm-like',
    capabilities: { suspend: true, destroy: true },
  });

  const daemon = await startTestDaemon({
    options: () => ({
      adapter: buildMockAgentAdapter(),
      gitTransports: ['file'],
      targets: [
        {
          id: 'local',
          kind: 'local-pty',
          options: {},
          identity: 'local:test',
          provider: createLocalPTYProvider(),
        },
        {
          id: 'remote-vm',
          kind: remote.kind,
          options: {},
          identity: 'test:remote-vm',
          provider: remote,
        },
      ],
      workspaceCleanup: { enabled: true, check: 'unpushed' },
    }),
  });

  const harness = createSessionActionsHarness(daemon.client);

  onTestFinished(harness.stop);

  const ctx = { ...harness, remote, client: daemon.client, directory: daemon.directory };

  ctx.remote.setDestroyFailure(new Error('the orchard host did not answer'));

  const spawned = await ctx.client.sendRequest('session.spawn', {
    target: 'remote-vm',
    cwd: ctx.directory,
    cols: 80,
    rows: 24,
  });

  const id = String(getRecord(spawned, 'session')['id']);

  await ctx.client.sendRequest('session.kill', { session: id });
  await ctx.actions.sendEnd({ daemon: null, id }, true);

  expect(ctx.overlay.notice).toInclude('the orchard host did not answer');
});
