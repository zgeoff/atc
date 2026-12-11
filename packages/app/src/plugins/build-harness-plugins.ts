import type { HarnessPlugin } from '@atc/config';
import { buildClaudePlugin } from '@atc/harness-claude';
import type { ClaudeAdapterOptions } from '@atc/harness-claude';
import { CODEX_PLUGIN } from '@atc/harness-codex';
import { GROK_PLUGIN } from '@atc/harness-grok';
import { PI_PLUGIN } from '@atc/harness-pi';

export function buildHarnessPlugins(options: ClaudeAdapterOptions = {}): HarnessPlugin[] {
  return [buildClaudePlugin(options), GROK_PLUGIN, CODEX_PLUGIN, PI_PLUGIN];
}
