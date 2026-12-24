import type { TUIHarness } from './start-tui-harness';

// While the agent step reads the agents, it drops enter and every move. It draws the
// selected row in inverse video only after the read, so wait for that row before a key.
export async function openAgentStep(tui: TUIHarness): Promise<void> {
  tui.reset();
  tui.write('n');

  await tui.waitFor('\u001B[7mClaude');
}
