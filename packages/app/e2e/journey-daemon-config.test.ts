import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePaths } from '@atc/config';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { createStubClaude } from '@atc/harness-claude/test-utils/create-stub-claude';
import { createStubCodex } from '@atc/harness-codex/test-utils/create-stub-codex';
import { createStubGrok } from '@atc/harness-grok/test-utils/create-stub-grok';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubComposer } from '../src/test-utils/create-stub-composer';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-config-');
  const atc = resolveATCCommand();
  const composer = createStubComposer(temporaryDirectory.path);
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  return {
    home: temporaryDirectory.path,
    paths: resolvePaths({
      HOME: temporaryDirectory.path,
      XDG_RUNTIME_DIR: temporaryDirectory.path,
    }),
    atc,
    configPath: join(configDir, 'config.json'),
    claude: createStubClaude(temporaryDirectory.path, { atc, composer }),
    grok: createStubGrok(temporaryDirectory.path, { atc, composer }),
    codex: createStubCodex(temporaryDirectory.path, { atc, composer }),
  };
}

test('it keeps the configured model and effort when a claude spawn sets neither', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        claude: { kind: 'claude', bin: ctx.claude, args: ['--model', 'opus', '--effort', 'low'] },
      },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 400,
    rows: 24,
  });

  const screen = await waitFor(async () => {
    const read = await client.sendRequest('session.screen', {
      session: getString(getRecord(ok, 'session'), 'id'),
    });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  expect(screen['text']).toInclude('args: --model opus --effort low --session-id ');
});

test('it keeps the configured model and effort when a gateway spawn sets neither', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        claude: { kind: 'claude', bin: ctx.claude, args: ['--model', 'opus', '--effort', 'low'] },
        zai: {
          kind: 'claude',
          baseURL: 'http://127.0.0.1:9',
          bin: ctx.claude,
          args: ['--model', 'opus', '--effort', 'low'],
        },
      },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'zai',
    cols: 400,
    rows: 24,
  });

  const screen = await waitFor(async () => {
    const read = await client.sendRequest('session.screen', {
      session: getString(getRecord(ok, 'session'), 'id'),
    });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  expect(screen['text']).toInclude('args: --model opus --effort low --session-id ');
});

test("it replaces the configured model with a claude spawn's model override", async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        claude: { kind: 'claude', bin: ctx.claude, args: ['--model', 'opus', '--effort', 'low'] },
      },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    model: 'sonnet',
    cols: 400,
    rows: 24,
  });

  const screen = await waitFor(async () => {
    const read = await client.sendRequest('session.screen', {
      session: getString(getRecord(ok, 'session'), 'id'),
    });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  expect(screen['text']).toInclude('args: --effort low --model sonnet --session-id ');
});

test("it replaces the configured model and effort with a gateway spawn's overrides", async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({
      agents: {
        claude: { kind: 'claude', bin: ctx.claude, args: ['--model', 'opus', '--effort', 'low'] },
        zai: {
          kind: 'claude',
          baseURL: 'http://127.0.0.1:9',
          bin: ctx.claude,
          args: ['--model', 'opus', '--effort', 'low'],
        },
      },
    }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'zai',
    model: 'haiku',
    effort: 'max',
    cols: 400,
    rows: 24,
  });

  const screen = await waitFor(async () => {
    const read = await client.sendRequest('session.screen', {
      session: getString(getRecord(ok, 'session'), 'id'),
    });

    expect(read['text']).toInclude('FAKE_CLAUDE_TERM:');

    return read;
  });

  expect(screen['text']).toInclude('args: --model haiku --effort max --session-id ');
});
