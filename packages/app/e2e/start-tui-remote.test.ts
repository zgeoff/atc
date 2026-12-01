import { expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import { startTestDaemon } from '../src/test-utils/start-test-daemon';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

function setupTest() {
  const tui = startTUIHarness({ createStateDB: createMigratedStateDB });

  return { tui, tokenFile: join(tui.home, 'box.token') };
}

test('it exits with the refusal when a reconnect to the remote daemon is refused its token', async () => {
  const ctx = setupTest();

  const remote = await startTestDaemon({
    options: (paths) => {
      writeFileSync(join(paths.directory, 'gateway-token'), `${'a'.repeat(32)}\n`);

      return {
        adapter: buildMockAgentAdapter(),
        principals: new Map([['laptop', ['local']]]),
        listen: {
          host: '127.0.0.1',
          port: 0,
          tokenFile: join(paths.directory, 'gateway-token'),
          failureDelayMs: 0,
        },
      };
    },
  });

  if (remote.daemon.listenPort === null) {
    throw new Error('the remote daemon bound no TCP port');
  }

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

  writeFileSync(join(remote.directory, 'gateway-token'), `${'b'.repeat(32)}\n`);

  remote.daemon.refreshTokens();

  const exitCode = await ctx.tui.waitForExit();

  expect(exitCode).toBe(1);

  expect(ctx.tui.read()).toInclude(
    `atc: daemon 'box' at 127.0.0.1:${remote.daemon.listenPort} refused the handshake as principal 'laptop': daemon.hello over TCP needs a valid bearer token. atc did not fall back to the local daemon.`,
  );
});

test('it exits with the daemon and its address when the remote daemon is unreachable, starting no local daemon', async () => {
  const ctx = setupTest();

  // The port is freed so nothing listens on it.
  const freed = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = freed.port;

  freed.stop(true);

  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  ctx.tui.writeConfig({
    daemons: {
      box: { address: `127.0.0.1:${port}`, principal: 'laptop', tokenFile: ctx.tokenFile },
    },
  });

  ctx.tui.boot(['--daemon', 'box']);

  const exitCode = await ctx.tui.waitForExit();

  expect(exitCode).toBe(1);

  expect(ctx.tui.read()).toInclude(
    `atc: cannot reach daemon 'box' at 127.0.0.1:${port}: no atc daemon listens at 127.0.0.1:${port}. atc did not fall back to the local daemon.`,
  );

  expect(existsSync(ctx.tui.paths.daemonPidFile)).toBe(false);
});

test('it exits with the names the config holds when the flag selects a daemon the config lacks', async () => {
  const ctx = setupTest();

  ctx.tui.writeConfig({
    daemons: {
      box: { address: '127.0.0.1:7420', principal: 'laptop', tokenFile: ctx.tokenFile },
    },
  });

  ctx.tui.boot(['--daemon', 'lab']);

  const exitCode = await ctx.tui.waitForExit();

  expect(exitCode).toBe(1);

  expect(ctx.tui.read()).toInclude(
    `atc: the daemons map of ${ctx.tui.configPath} holds no daemon 'lab'; it holds box. atc did not fall back to the local daemon.`,
  );

  expect(existsSync(ctx.tui.paths.daemonPidFile)).toBe(false);
});
