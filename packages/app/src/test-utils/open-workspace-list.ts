import { KEYS } from '@atc/core/test-utils/keys';
import { openAgentStep } from './open-agent-step';
import type { TUIHarness } from './start-tui-harness';

// Leaves the capture holding the list's first draws, so a caller can wait for a source's row or
// notice whether it arrived before or after this returns.
export async function openWorkspaceList(tui: TUIHarness): Promise<void> {
  await openAgentStep(tui);

  tui.reset();
  tui.write(KEYS.enter);

  await tui.waitFor('spawn: workspace');
}
