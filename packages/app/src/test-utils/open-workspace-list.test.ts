import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildStubSignedOutGH } from '@atc/source-github/test-utils/build-stub-signed-out-gh';
import { createStubBin } from '@zgeoff/testing/bin';
import { openWorkspaceList } from './open-workspace-list';
import { startTUIDaemon } from './start-tui-daemon';
import { startTUIHarness } from './start-tui-harness';

// A signed-out `gh` on the PATH lets the GitHub rows settle without any call to GitHub.
async function setupTest() {
  const tui = startTUIHarness({ createStateDB: () => {} });

  createStubBin(join(tui.home, 'bin'), 'gh', { script: buildStubSignedOutGH() });

  await startTUIDaemon(tui);

  tui.boot();

  await tui.waitFor('no sessions');

  return { tui };
}

test('it leaves a capture that starts at the workspace list', async () => {
  const ctx = await setupTest();

  await openWorkspaceList(ctx.tui);

  expect(ctx.tui.read()).not.toInclude('spawn: agent');
});
