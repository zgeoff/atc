import { expect, test } from 'bun:test';
import { createTempDir } from '@zgeoff/testing/fs';
import { localDigestEnv } from '../verify/constants.ts';
import { runLocalDaemon } from './run-local-daemon.ts';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-run-local-daemon-');

  const env = {
    ATC_TEST_HOME: temporaryDirectory.path,
    ATC_CLI_ENTRY: '/repo/cli.ts',
    ATC_GATEWAY_ENTRY: '/repo/gateway.ts',
  };

  return { env };
}

test('it refuses a process that with-test-home.sh did not start', async () => {
  await expect(runLocalDaemon({})).rejects.toThrow(/with-test-home\.sh/u);
});

test('it refuses a run that has no digest of the local client', async () => {
  const ctx = setupTest();

  await expect(runLocalDaemon(ctx.env)).rejects.toThrowWithMessage(
    Error,
    `${localDigestEnv} is unset: \`bun verify up\` sets it`,
  );
});

test('it refuses a run whose digest is empty', async () => {
  const ctx = setupTest();

  await expect(runLocalDaemon({ ...ctx.env, [localDigestEnv]: '' })).rejects.toThrow(
    `${localDigestEnv} is unset`,
  );
});
