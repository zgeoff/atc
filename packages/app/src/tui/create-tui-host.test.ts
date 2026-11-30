import { expect, onTestFinished, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { configFile } from '@atc/config';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { createScreenModel } from '@atc/daemon';
import { logClientEvent } from '@atc/lifecycle';
import { buildMockLifecycleHost } from '@atc/lifecycle/test-utils/build-mock-lifecycle-host';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import type { DaemonBoot } from '@atc/protocol';
import {
  DaemonLinkFailureError,
  createDaemonLinks,
  createFleetMirror,
  createSessionEmulator,
} from '@atc/tui';
import type { DaemonEvent } from '@atcx/contract';
import { waitFor } from '@zgeoff/testing';
import { startTestDaemon } from '../test-utils/start-test-daemon';
import { createTUIHost } from './create-tui-host';

async function setupTest() {
  const local = await startTestDaemon({ options: () => ({ adapter: buildMockAgentAdapter() }) });
  const remote = await startTestDaemon({ options: () => ({ adapter: buildMockAgentAdapter() }) });

  const clock = buildStubClock(1_000_000);
  const mirror = createFleetMirror(null);
  const events: [string | null, DaemonEvent][] = [];
  const boots = { remote: 0 };
  const failures: DaemonLinkFailureError[] = [];

  const openBoot = async (daemon: typeof local): Promise<DaemonBoot> => ({
    client: await daemon.openClient(),
    stale: false,
    lastUsedAgent: 'claude',
    socketPath: daemon.socketPath,
  });

  const links = createDaemonLinks({
    daemons: [
      {
        name: null,
        bootDaemon: () => openBoot(local),
        restartDaemon: () => Promise.resolve(false),
        listingCache: { readListing: () => null, writeListing: () => Promise.resolve() },
      },
      {
        name: 'box',
        bootDaemon: () => {
          boots.remote += 1;

          const failure = failures.shift();

          return failure === undefined ? openBoot(remote) : Promise.reject(failure);
        },
        listingCache: { readListing: () => null, writeListing: () => Promise.resolve() },
      },
    ],
    clock,
    mirror,
    onEvent: (daemon, event) => {
      events.push([daemon, event]);
    },
    readAgents: () => Promise.resolve(),
    logEvent: () => {},
  });

  onTestFinished(links.stop);

  const primaryBoot = await openBoot(local);

  links.setPrimary({ kind: 'up' }, primaryBoot);

  const spawn = async (daemon: typeof local, name: string) => {
    await daemon.client.sendRequest('session.spawn', {
      cwd: daemon.directory,
      agent: 'claude',
      name,
      cols: 80,
      rows: 24,
    });
  };

  return { local, remote, clock, mirror, events, boots, failures, links, spawn };
}

test("it hands the client lifecycle's client event log, so the client writes no log file itself", () => {
  const host = createTUIHost(buildMockLifecycleHost());

  expect(host.logEvent).toBe(logClientEvent);
});

test('it hands the client the local daemon as its primary, with no daemon name', () => {
  const host = createTUIHost(buildMockLifecycleHost());

  expect(host.daemons.map((daemon) => daemon.name)).toStrictEqual([null]);
});

test('it follows the local daemon with each daemon of the config in config order', () => {
  mkdirSync(dirname(configFile), { recursive: true });

  onTestFinished(() => {
    rmSync(configFile, { force: true });
  });

  writeFileSync(
    configFile,
    JSON.stringify({
      daemons: {
        lab: { address: '127.0.0.1:7421', principal: 'laptop', tokenFile: '/tmp/lab.token' },
        box: { address: '127.0.0.1:7420', principal: 'laptop', tokenFile: '/tmp/box.token' },
      },
    }),
  );

  const host = createTUIHost(buildMockLifecycleHost());

  expect(host.daemons.map((daemon) => daemon.name)).toStrictEqual([null, 'lab', 'box']);
});

test('it brings a remote daemon up with its sessions in the mirror, and the primary stays up', async () => {
  const ctx = await setupTest();

  await ctx.spawn(ctx.remote, 'on-the-box');

  ctx.links.openRemotes();

  await waitFor(() => {
    expect(ctx.links.stateOf('box')).toStrictEqual({ kind: 'up' });
  });

  expect({
    sessions: ctx.mirror.sessions.map((session) => [session.daemon, session.name]),
    up: ctx.links.upDaemons(),
    agent: ctx.links.lastUsedAgent('box'),
  }).toStrictEqual({ sessions: [['box', 'on-the-box']], up: [null, 'box'], agent: 'claude' });
});

test('it reaches each daemon through its own client', async () => {
  const ctx = await setupTest();

  await ctx.spawn(ctx.local, 'here');
  await ctx.spawn(ctx.remote, 'there');

  ctx.links.openRemotes();

  await waitFor(() => {
    expect(ctx.links.stateOf('box').kind).toBe('up');
  });

  const listOf = async (daemon: string | null) => {
    const listed = await ctx.links.clientFor(daemon)?.sendRequest('session.list');

    return listed?.['sessions'];
  };

  expect([await listOf(null), await listOf('box')]).toStrictEqual([
    [expect.objectContaining({ name: 'here' })],
    [expect.objectContaining({ name: 'there' })],
  ]);
});

test("it routes a remote daemon's events to that daemon", async () => {
  const ctx = await setupTest();

  ctx.links.openRemotes();

  await waitFor(() => {
    expect(ctx.links.stateOf('box').kind).toBe('up');
  });

  await ctx.spawn(ctx.remote, 'late-one');

  await waitFor(() => {
    expect(
      ctx.events.some(([daemon, event]) => daemon === 'box' && event.ev === 'SessionAdded'),
    ).toBe(true);
  });
});

test('it gives no client and keeps the rows while the remote daemon is down, then replaces the rows once it is back', async () => {
  const ctx = await setupTest();

  await ctx.spawn(ctx.remote, 'survivor');

  ctx.links.openRemotes();

  await waitFor(() => {
    expect(ctx.links.stateOf('box').kind).toBe('up');
  });

  await ctx.remote.stop();

  ctx.clock.advance(0);

  await waitFor(() => {
    expect(ctx.links.stateOf('box').kind).toBe('down');
  });

  const whileDown = {
    client: ctx.links.clientFor('box'),
    rows: ctx.mirror.sessions.map((session) => session.name),
    local: ctx.links.stateOf(null),
  };

  await ctx.remote.restart();
  await ctx.spawn(ctx.remote, 'after-restart');

  await waitFor(() => {
    ctx.clock.advance(2000);

    expect(ctx.links.stateOf('box').kind).toBe('up');
  });

  expect({
    whileDown,
    rows: ctx.mirror.sessions.map((session) => session.name).toSorted(),
  }).toStrictEqual({
    whileDown: { client: null, rows: ['survivor'], local: { kind: 'up' } },
    rows: ['after-restart'],
  });
});

test.each([
  { kind: 'unauthorized', message: 'daemon box refused the token' },
  { kind: 'mismatched', message: 'daemon atc/7.14.0 speaks v14' },
] as const)(
  'it holds the state $kind and boots again every 30 seconds until the daemon accepts',
  async (row) => {
    const ctx = await setupTest();

    ctx.failures.push(
      new DaemonLinkFailureError(row.kind, row.message),
      new DaemonLinkFailureError(row.kind, row.message),
    );

    ctx.links.openRemotes();

    await waitFor(() => {
      expect(ctx.links.stateOf('box')).toStrictEqual({ kind: row.kind, detail: row.message });
    });

    const first = ctx.boots.remote;

    ctx.clock.advance(29_000);

    const early = ctx.boots.remote;

    ctx.clock.advance(1000);

    await waitFor(() => {
      expect(ctx.boots.remote).toBe(first + 1);
    });

    ctx.clock.advance(30_000);

    await waitFor(() => {
      expect(ctx.links.stateOf('box')).toStrictEqual({ kind: 'up' });
    });

    expect({ early, first }).toStrictEqual({ early: first, first });
  },
);

test('it reports a daemon that cannot be reached as down with the failure text', async () => {
  const ctx = await setupTest();

  ctx.failures.push(
    new DaemonLinkFailureError('down', "cannot reach daemon 'box' at 127.0.0.1:1: ECONNREFUSED"),
  );

  ctx.links.openRemotes();

  await waitFor(() => {
    expect(ctx.links.stateOf('box')).toStrictEqual({
      kind: 'down',
      detail: "cannot reach daemon 'box' at 127.0.0.1:1: ECONNREFUSED",
    });
  });
});

test.each([
  { name: 'the cursor DECSC saved', before: 'ab\u001B7\u001B[4;9Hz', after: '\u001B8X' },
  { name: 'the pen DECSC saved', before: '\u001B[32m\u001B7\u001B[0mq', after: '\u001B8X' },
  { name: 'the current pen', before: 'a\u001B[1;31;4mb', after: 'c' },
  { name: 'custom tab stops', before: '\u001B[3g\u001B[1;4H\u001BH\u001B[1;1H', after: '\tX' },
  { name: 'the DEC line-drawing charset', before: '\u001B(0', after: 'qqq' },
  { name: 'a charset shifted into G1', before: '\u001B)0\u000E', after: 'qx' },
  { name: 'a wrap pending at the last column', before: 'x'.repeat(20), after: 'Z' },
  { name: 'a wrap pending after a wide grapheme', before: `${'x'.repeat(18)}漢`, after: 'Z' },
  { name: 'the cursor shape', before: '\u001B[6 q', after: '' },
  { name: 'a curly coloured underline', before: '\u001B[4:3;58;2;9;8;7mS\u001B[0m', after: '' },
  {
    name: 'every SGR attribute',
    before: '\u001B[1;2;3;4:2;5;7;8;9;53;38;5;100;48;2;1;2;3mS\u001B[0m',
    after: '',
  },
  {
    name: 'a link over wide text',
    before: '\u001B]8;;https://example.test/a\u0007漢字link\u001B]8;;\u0007 plain',
    after: 'z',
  },
  { name: 'emoji widths', before: '👍🏽🇳🇿👩‍💻❤️x', after: 'y' },
  {
    name: 'the normal screen cursor under the alternate screen',
    before: 'normal\u001B[3;5H\u001B[?1049halt',
    after: '\u001B[?1049lX',
  },
  {
    name: 'a kitty stack on each screen',
    before: '\u001B[>1u\u001B[?1049h\u001B[>3u\u001B[>7u',
    after: '\u001B[<u\u001B[?1049l',
  },
])('it restores $name through a full replay', async (row) => {
  const size = { cols: 20, rows: 6 };

  const facts = {
    depth: 'truecolor' as const,
    background: { red: 0, green: 0, blue: 0 },
    foreground: { red: 255, green: 255, blue: 255 },
    kittyKeyboard: true,
  };

  const readFacts = () => facts;
  const model = createScreenModel(size.cols, size.rows);
  const direct = createSessionEmulator({ ...size, readFacts });
  const replayed = createSessionEmulator({ ...size, readFacts });

  onTestFinished(() => {
    model.stop();
    direct.dispose();
    replayed.dispose();
  });

  const readScreens = () =>
    [direct, replayed].map((emulator) => ({
      rows: Array.from({ length: size.rows }, (_, line) =>
        Array.from({ length: size.cols }, (_unused, col) => emulator.readCell(col, line)),
      ),
      cursor: emulator.readCursor(),
      modes: emulator.readInputModes(),
    }));

  const ctx = { model, direct, replayed, readScreens };

  ctx.model.record(row.before);

  await ctx.direct.write(row.before);

  const captured = await ctx.model.captureStateReplay(() => 0);

  await ctx.replayed.write(captured.replay);
  await Promise.all([ctx.direct.write(row.after), ctx.replayed.write(row.after)]);

  const [directScreen, replayedScreen] = ctx.readScreens();

  expect(replayedScreen).toStrictEqual(directScreen);
});

test('it leaves the scrollback out of a full replay', async () => {
  const size = { cols: 20, rows: 6 };

  const facts = {
    depth: 'truecolor' as const,
    background: { red: 0, green: 0, blue: 0 },
    foreground: { red: 255, green: 255, blue: 255 },
    kittyKeyboard: true,
  };

  const readFacts = () => facts;
  const model = createScreenModel(size.cols, size.rows);
  const direct = createSessionEmulator({ ...size, readFacts });
  const replayed = createSessionEmulator({ ...size, readFacts });

  onTestFinished(() => {
    model.stop();
    direct.dispose();
    replayed.dispose();
  });

  const readScreens = () =>
    [direct, replayed].map((emulator) => ({
      rows: Array.from({ length: size.rows }, (_, row) =>
        Array.from({ length: size.cols }, (_unused, col) => emulator.readCell(col, row)),
      ),
      cursor: emulator.readCursor(),
      modes: emulator.readInputModes(),
    }));

  const ctx = { model, direct, replayed, readScreens };
  const history = Array.from({ length: 200 }, (_, line) => `history line ${line}`).join('\r\n');

  ctx.model.record(history);

  const captured = await ctx.model.captureStateReplay(() => 0);

  expect(captured.replay).not.toInclude('history line 100');
});
