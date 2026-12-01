import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KEYS } from '@atc/core/test-utils/keys';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { buildMockAgentProfile } from '@atc/plugin-api/test-utils/build-mock-agent-profile';
import { buildDirsSource } from '@atc/source-dirs';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { waitFor } from '@zgeoff/testing';
import { startTestDaemon } from '../src/test-utils/start-test-daemon';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

function setupTest() {
  const tui = startTUIHarness({ createStateDB: createMigratedStateDB });

  return { tui, tokenFile: join(tui.home, 'box.token') };
}

test('it shows the fleet of the remote daemon the flag selects and starts no local daemon', async () => {
  const ctx = setupTest();

  const remote = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['laptop', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
      };
    },
  });

  if (remote.daemon.listenPort === null) {
    throw new Error('the remote daemon bound no TCP port');
  }

  await remote.client.sendRequest('session.spawn', {
    cwd: remote.directory,
    agent: 'claude',
    name: 'on-the-box',
    cols: 80,
    rows: 24,
  });

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  ctx.tui.writeConfig({
    daemons: {
      box: {
        address: `127.0.0.1:${remote.daemon.listenPort}`,
        principal: 'laptop',
        tokenFile: ctx.tokenFile,
      },
    },
  });

  ctx.tui.boot(['--daemon', 'box']);

  await ctx.tui.waitFor('n  new');

  ctx.tui.write(KEYS.ctrlSpace);

  await ctx.tui.waitFor('╭─ ');
  await ctx.tui.waitFor('on-the-box');

  // The client draws the status bar on a 50 ms timer after it draws the
  // list, so the list can show before the daemon's name does.
  await ctx.tui.waitFor('@box');

  expect(existsSync(ctx.tui.paths.daemonPidFile)).toBe(false);
});

test("it lists only the remote daemon's directories and spawns in the first of them", async () => {
  const ctx = setupTest();

  const remote = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        // a binary the daemon finds, so it lists the agent as one it can start
        adapter: buildMockAgentAdapter({ profile: buildMockAgentProfile({ bin: 'sleep' }) }),
        principals: new Map([['laptop', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        sources: [
          buildDirsSource({
            id: 'dirs',
            roots: [],
            readZoxideDirs: () => Promise.resolve([]),
            homeDir: paths.directory,
          }),
        ],
      };
    },
  });

  if (remote.daemon.listenPort === null) {
    throw new Error('the remote daemon bound no TCP port');
  }

  mkdirSync(join(remote.directory, 'alpha-box'));

  await remote.client.sendRequest('session.spawn', {
    cwd: join(remote.directory, 'alpha-box'),
    agent: 'claude',
    name: 'earlier',
    cols: 80,
    rows: 24,
  });

  mkdirSync(join(ctx.tui.home, 'projects', 'client-proj'), { recursive: true });
  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  ctx.tui.writeConfig({
    dirs: { roots: [join(ctx.tui.home, 'projects')] },
    daemons: {
      box: {
        address: `127.0.0.1:${remote.daemon.listenPort}`,
        principal: 'laptop',
        tokenFile: ctx.tokenFile,
      },
    },
  });

  ctx.tui.boot(['--daemon', 'box']);

  await ctx.tui.waitFor('n  new');

  ctx.tui.write('n');

  await ctx.tui.waitFor('spawn: workspace');
  await ctx.tui.waitFor('~/alpha-box');

  expect(ctx.tui.read()).not.toInclude('client-proj');

  ctx.tui.write(KEYS.enter);

  await ctx.tui.waitFor('spawn: name');

  ctx.tui.write(`far-one${KEYS.enter}`);

  await ctx.tui.waitFor('spawn: initial prompt');

  ctx.tui.write(KEYS.enter);

  const spawned = { name: 'far-one', cwd: join(remote.directory, 'alpha-box') };

  await waitFor(async () => {
    const listed = await remote.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain(spawned);
  });
});

test("it completes and resolves a typed ~ path on the remote daemon's host", async () => {
  const ctx = setupTest();

  const remote = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        // The daemon lists an agent as startable only if it finds the binary, so use one that exists on the host.
        adapter: buildMockAgentAdapter({ profile: buildMockAgentProfile({ bin: 'sleep' }) }),
        principals: new Map([['laptop', ['local']]]),
        listen: { host: '127.0.0.1', port: 0, tokenFile: join(paths.directory, 'gateway-token') },
        sources: [
          buildDirsSource({
            id: 'dirs',
            roots: [],
            readZoxideDirs: () => Promise.resolve([]),
            homeDir: paths.directory,
          }),
        ],
      };
    },
  });

  if (remote.daemon.listenPort === null) {
    throw new Error('the remote daemon bound no TCP port');
  }

  // Only the remote daemon's host holds beta-box, so a completion read on
  // the client's host finds nothing.
  mkdirSync(join(remote.directory, 'beta-box'));
  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  ctx.tui.writeConfig({
    daemons: {
      box: {
        address: `127.0.0.1:${remote.daemon.listenPort}`,
        principal: 'laptop',
        tokenFile: ctx.tokenFile,
      },
    },
  });

  ctx.tui.boot(['--daemon', 'box']);

  await ctx.tui.waitFor('n  new');

  ctx.tui.write('n');

  await ctx.tui.waitFor('spawn: workspace');

  ctx.tui.reset();
  ctx.tui.write('~/bet');

  await ctx.tui.waitFor('~/beta-box');

  ctx.tui.write(KEYS.enter);

  await ctx.tui.waitFor('spawn: name');

  ctx.tui.write(`far-two${KEYS.enter}`);

  await ctx.tui.waitFor('spawn: initial prompt');

  ctx.tui.write(KEYS.enter);

  const spawned = { name: 'far-two', cwd: join(remote.directory, 'beta-box') };

  await waitFor(async () => {
    const listed = await remote.client.sendRequest('session.list');

    expect(listed['sessions']).toPartiallyContain(spawned);
  });
});
