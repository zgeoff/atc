import { expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startStubLegacyDaemon } from '@atc/protocol/test-utils/start-stub-legacy-daemon';
import { PROTOCOL_V } from '@atc/protocol/wire';
import { createMigratedStateDB } from '@atc/store/test-utils/create-migrated-state-db';
import invariant from 'tiny-invariant';
import { startTUIHarness } from '../src/test-utils/start-tui-harness';

function setupTest() {
  const tui = startTUIHarness({ createStateDB: createMigratedStateDB });

  return { tui, tokenFile: join(tui.home, 'box.token') };
}

test('it exits with both builds and versions when the remote daemon speaks another protocol, starting no local daemon', async () => {
  const ctx = setupTest();

  const legacy = startStubLegacyDaemon(
    { hostname: '127.0.0.1', port: 0 },
    { protocol: PROTOCOL_V + 1 },
  );

  invariant(legacy.port !== null, 'the stub daemon bound no TCP port');
  writeFileSync(ctx.tokenFile, `${'a'.repeat(32)}\n`);

  ctx.tui.writeConfig({
    daemons: {
      box: { address: `127.0.0.1:${legacy.port}`, principal: 'laptop', tokenFile: ctx.tokenFile },
    },
  });

  ctx.tui.boot(['--daemon', 'box']);

  const exitCode = await ctx.tui.waitForExit();

  expect(exitCode).toBe(1);

  expect(ctx.tui.read()).toInclude(
    `atc: daemon 'box' at 127.0.0.1:${legacy.port} speaks another contract major than this client,`,
  );

  expect(ctx.tui.read()).toInclude(
    `speaks protocol v${PROTOCOL_V}, daemon atc/legacy-build speaks v${PROTOCOL_V + 1}`,
  );

  expect(ctx.tui.read()).toInclude('atc did not fall back to the local daemon.');
  expect(existsSync(ctx.tui.paths.daemonPidFile)).toBe(false);
});
