import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { resolveATCCommand } from '@atc/core/test-utils/resolve-atc-command';
import { startDaemonProcess } from '@atc/lifecycle/test-utils/start-daemon-process';
import { waitFor } from '@zgeoff/testing';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-e2e-peer-');
  const configDir = join(temporaryDirectory.path, '.config', 'atc');

  mkdirSync(configDir, { recursive: true });

  return {
    home: temporaryDirectory.path,
    atc: resolveATCCommand(),
    configPath: join(configDir, 'config.json'),
    probe: join(
      import.meta.dir,
      '..',
      '..',
      'protocol',
      'src',
      'test-utils',
      'run-stub-peer-probe.ts',
    ),
    outPath: join(temporaryDirectory.path, 'probe.json'),
  };
}

test('it lets a process inside a session that drops ATC_SESSION_ID act as the owner where the kernel gives no peer pid', async () => {
  const ctx = setupTest();

  writeFileSync(
    ctx.configPath,
    JSON.stringify({ agents: { claude: { bin: join(ctx.home, 'probe-agent') } } }),
  );

  const daemon = startDaemonProcess({ command: ctx.atc, home: ctx.home });

  createStubBin(ctx.home, 'probe-agent', {
    script: `#!/usr/bin/env bash
read -r _
own="$ATC_SESSION_ID"
env -u ATC_SESSION_ID "${process.execPath}" "${ctx.probe}" scope-add "${daemon.socketPath}" "$own" "${ctx.outPath}"
exec cat
`,
  });

  const client = await daemon.openClient();

  await client.sendHello('atc/test');

  const spawned = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(spawned, 'session'), 'id');

  await client.sendRequest('session.input', { session: id, data: 'go\r' });

  const outcome = await waitFor((): unknown => JSON.parse(readFileSync(ctx.outPath, 'utf8')));

  expect(outcome).toStrictEqual({ ok: true });
});
