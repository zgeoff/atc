import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { updateEnv } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { loadClaudeStatusLine } from './load-claude-statusline';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-claude-statusline-');

  return { home: temporaryDirectory.path };
}

test("it reads the statusline from the home's Claude config folder", () => {
  const ctx = setupTest();

  updateEnv('CLAUDE_CONFIG_DIR', undefined);
  mkdirSync(join(ctx.home, '.claude'));
  writeFileSync(join(ctx.home, '.claude', 'settings.json'), '{"statusLine":{"padding":2}}');

  expect(loadClaudeStatusLine(ctx.home)).toStrictEqual({ padding: 2 });
});

test('it reads the statusline from the config folder CLAUDE_CONFIG_DIR sets over the one in the home', () => {
  const ctx = setupTest();
  const configDir = join(ctx.home, 'claude-config');

  mkdirSync(join(ctx.home, '.claude'));
  mkdirSync(configDir);
  writeFileSync(join(ctx.home, '.claude', 'settings.json'), '{"statusLine":{"command":"home"}}');
  writeFileSync(join(configDir, 'settings.json'), '{"statusLine":{"command":"ccline"}}');
  updateEnv('CLAUDE_CONFIG_DIR', configDir);

  expect(loadClaudeStatusLine(ctx.home)).toStrictEqual({ command: 'ccline' });
});

test('it reads a missing settings file as no statusline', () => {
  const ctx = setupTest();

  updateEnv('CLAUDE_CONFIG_DIR', undefined);

  expect(loadClaudeStatusLine(ctx.home)).toStrictEqual({});
});
