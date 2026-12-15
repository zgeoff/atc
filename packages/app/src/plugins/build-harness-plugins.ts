import type { HarnessPlugin } from '@atc/config';
import { buildClaudePlugin } from '@atc/harness-claude';
import type { ClaudeAdapterOptions } from '@atc/harness-claude';
import { CODEX_PLUGIN } from '@atc/harness-codex';
import { GROK_PLUGIN } from '@atc/harness-grok';
import { buildPiPlugin } from '@atc/harness-pi';
import type { AgentAdapter } from '@atc/plugin-api';

export interface HarnessPluginOptions extends ClaudeAdapterOptions {
  // Reads a pi session's transcript from the store the daemon keeps for it.
  readonly readPiTranscript?: AgentAdapter['readTranscript'];
}

export function buildHarnessPlugins(options: HarnessPluginOptions = {}): HarnessPlugin[] {
  const { readPiTranscript, ...claude } = options;

  return [buildClaudePlugin(claude), GROK_PLUGIN, CODEX_PLUGIN, buildPiPlugin(readPiTranscript)];
}
