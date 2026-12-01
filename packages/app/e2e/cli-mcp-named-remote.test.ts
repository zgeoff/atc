import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePaths } from '@atc/config';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createTempDir } from '@zgeoff/testing/fs';
import { runATC } from '../src/test-utils/run-atc';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-mcp-remote-');

  return {
    home: temporaryDirectory.path,
    paths: resolvePaths({
      HOME: temporaryDirectory.path,
      XDG_RUNTIME_DIR: temporaryDirectory.path,
    }),
    configPath: join(temporaryDirectory.path, '.config', 'atc', 'config.json'),
    tokenFile: join(temporaryDirectory.path, 'box.token'),
  };
}

test('it exits naming the daemon when the flag names one the config lacks', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.home, '.config', 'atc'), { recursive: true });

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      daemons: {
        box: { address: '127.0.0.1:7420', principal: 'laptop', tokenFile: ctx.tokenFile },
      },
    }),
  );

  const result = await runATC({
    command: resolveATCCommand(),
    args: ['mcp', '--daemon', 'lab'],
    home: ctx.home,
  });

  expect(result.exitCode).toBe(1);

  expect(result.stderr).toInclude(
    `atc mcp: the daemons map of ${ctx.configPath} holds no daemon 'lab'; it holds box. atc did not fall back to the local daemon.`,
  );

  expect(existsSync(ctx.paths.daemonPidFile)).toBe(false);
});
