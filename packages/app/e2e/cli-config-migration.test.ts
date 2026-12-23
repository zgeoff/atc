import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { setupMCPHome } from '@atc/lifecycle/test-utils/setup-mcp-home';
import { runATC } from '../src/test-utils/run-atc';

function setupTest() {
  const mcpHome = setupMCPHome();

  return {
    home: mcpHome.home,
    configPath: join(mcpHome.home, '.config', 'atc', 'config.json'),
  };
}

test('it reports a config it updates on stderr when the command boots the daemon', async () => {
  const ctx = setupTest();

  writeFileSync(ctx.configPath, '{"dirs":{"roots":["~/code"]}}');

  const pruned = await runATC({
    command: resolveATCCommand(),
    args: ['workspaces', 'prune'],
    home: ctx.home,
  });

  expect(pruned.stderr).toStartWith(
    'atc: config: config.json is updated to the current setting names: dirs is now sources.dirs; the old file is kept at ',
  );

  expect(JSON.parse(readFileSync(ctx.configPath, 'utf8'))).toStrictEqual({
    sources: { dirs: { roots: ['~/code'] }, github: {}, git: {} },
  });
});
