import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePaths } from '@atc/config';
import { readJSONRecord } from '@atc/core/test-utils/read-json-record';
import { readSourceEntry } from '@atc/core/test-utils/read-source-entry';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createHostServices } from '../src/daemon/create-host-services';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-daemon-boot-');

  // The client reads its paths from its environment, so each test boots it in a subprocess.
  const env = {
    ...process.env,
    HOME: temporaryDirectory.path,
    XDG_RUNTIME_DIR: temporaryDirectory.path,
  };

  const paths = resolvePaths(env);

  mkdirSync(paths.stateDir, { recursive: true });

  return {
    directory: temporaryDirectory.path,
    paths,
    stateDir: paths.stateDir,
    sockPath: paths.daemonSocketPath,
    env,
    bootModule: join(
      import.meta.dir,
      '..',
      '..',
      'lifecycle',
      'src',
      'boot',
      'boot-daemon-client.ts',
    ),
    hostModule: join(import.meta.dir, '..', 'src', 'daemon', 'build-lifecycle-host.ts'),
    servicesModule: join(import.meta.dir, '..', 'src', 'daemon', 'create-host-services.ts'),
  };
}

test('it stops a daemon on another protocol and boots its own build when the caller confirms the restart', async () => {
  const ctx = setupTest();

  const legacy = Bun.spawn(
    [
      process.execPath,
      join(
        import.meta.dir,
        '..',
        '..',
        'lifecycle',
        'src',
        'test-utils',
        'run-stub-legacy-daemon.ts',
      ),
      ctx.sockPath,
      ctx.stateDir,
    ],
    { env: ctx.env, stdout: 'pipe', stderr: 'inherit' },
  );

  registerTestCleanup(async () => {
    legacy.kill('SIGTERM');

    await legacy.exited;
  });

  await legacy.stdout.getReader().read();

  writeFileSync(
    join(ctx.directory, 'probe.ts'),
    `import { bootDaemonClient } from '${ctx.bootModule}';
import { buildLifecycleHost } from '${ctx.hostModule}';
import { createHostServices } from '${ctx.servicesModule}';
const asked = [];
const invocation = {
  argv: ${JSON.stringify([process.execPath, readSourceEntry('atc')])},
  readBuild: () => ${JSON.stringify(createHostServices().build)},
};
const boot = await bootDaemonClient({ ...buildLifecycleHost(process.env, createHostServices()), invocation }, {
  onProtocolMismatch: (mismatch) => { asked.push(mismatch.daemonPID); return Promise.resolve(true); },
});
await boot.client.sendRequest('daemon.quit');
boot.client.stop();
process.stdout.write(JSON.stringify({ asked, stale: boot.stale }));
process.exit(0);
`,
  );

  const subprocess = Bun.spawn([process.execPath, join(ctx.directory, 'probe.ts')], {
    env: ctx.env,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  registerTestCleanup(() => {
    subprocess.kill();
  });

  const stdout = await new Response(subprocess.stdout).text();

  await subprocess.exited;
  await legacy.exited;

  const out = await readJSONRecord(new Response(stdout));

  expect(out['asked']).toStrictEqual([legacy.pid]);
  expect(out['stale']).toBe(false);
  expect(legacy.signalCode).toBe('SIGTERM');
});
