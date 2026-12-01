import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { resolveUnprivilegedUser } from '@atc/core/test-utils/resolve-unprivileged-user';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-config-file-');
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  const configPath = join(configDir, 'config.json');

  writeFileSync(configPath, '{}');

  // The daemon reads the file as the user that runs it, so the kernel decides the refusal.
  chmodSync(configPath, 0o000);

  return {
    home: temporaryDirectory.path,
    atc: resolveATCCommand(),
    configPath,
    user: resolveUnprivilegedUser(),
  };
}

test.each([
  ['without a target', undefined],
  ['on the local target', 'local'],
])(
  'it refuses a spawn %s when the config file cannot be read and starts no session',
  async (_label, target) => {
    const ctx = setupTest();
    const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home, user: ctx.user });

    const client = await daemon.openClient();

    await client.sendHello('atc/test');

    const spawn = client.sendRequest('session.spawn', { cwd: ctx.home, target });

    await expect(spawn).rejects.toMatchObject({
      code: 'target_config_invalid',
      data: { problem: 'config_unreadable', path: ctx.configPath, detail: 'EACCES' },
    });

    const listed = await client.sendRequest('session.list');

    expect(listed).toStrictEqual({ sessions: [] });
  },
);
