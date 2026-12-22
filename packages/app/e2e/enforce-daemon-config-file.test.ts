import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { resolveUnprivilegedUser } from '@atc/core/test-utils/resolve-unprivileged-user';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { readStoredRows } from '@atc/store';
import { waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-config-file-');
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  const configPath = join(configDir, 'config.json');

  writeFileSync(configPath, '{}');

  // A stand-in for each agent CLI that notes its start, so the test can tell a harness ran.
  const binDir = join(temporaryDirectory.path, 'bin');
  const startedPath = join(temporaryDirectory.path, 'harness-started');

  mkdirSync(binDir);

  for (const agent of ['claude', 'codex', 'grok']) {
    const stub = join(binDir, agent);

    writeFileSync(stub, `#!/bin/sh\necho ${agent} >> "${startedPath}"\n`);
    chmodSync(stub, 0o755);
  }

  // The daemon reads the file as the user that runs it, so the kernel decides the refusal.
  chmodSync(configPath, 0o000);

  return {
    home: temporaryDirectory.path,
    atc: resolveATCCommand(),
    configPath,
    binDir,
    startedPath,
    user: resolveUnprivilegedUser(),
  };
}

test.each([
  ['without a target', undefined],
  ['on the local target', 'local'],
])(
  'it refuses a spawn %s when the config file cannot be read and starts no session or harness',
  async (_label, target) => {
    const ctx = setupTest();

    const daemon = startDaemonProcess({
      command: ctx.atc,
      home: ctx.home,
      user: ctx.user,
      env: { PATH: `${ctx.binDir}:/usr/sbin:/usr/bin:/bin` },
    });

    const client = await daemon.openClient();

    await client.sendHello('atc/test');

    const spawn = client.sendRequest('session.spawn', { cwd: ctx.home, target });

    await expect(spawn).rejects.toMatchObject({
      code: 'target_config_invalid',
      data: { problem: 'config_unreadable', path: ctx.configPath, detail: 'EACCES' },
    });

    await Promise.allSettled([spawn]);

    const listed = await client.sendRequest('session.list');

    expect(listed).toStrictEqual({ sessions: [] });

    const stored = await readStoredRows(client);

    expect(stored).toStrictEqual([]);

    // The source run answers a headless run with the SDK's bundled claude, not the stand-in on
    // PATH, so the stand-in's note alone proves nothing there. Any claude that starts, the
    // stand-in or the bundled one, leaves a note or its own config in the home it runs in.
    const traces = [ctx.startedPath, join(ctx.home, '.claude'), join(ctx.home, '.claude.json')];

    await expect(
      waitFor(
        () => {
          const found = traces.filter((path) => existsSync(path));

          if (found.length === 0) {
            throw new Error('no claude has started');
          }

          return found;
        },
        { timeoutMs: 1000 },
      ),
    ).toReject();
  },
);
