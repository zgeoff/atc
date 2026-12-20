import type { Config } from '@atc/config';
import type { ClaudeAdapterOptions } from '@atc/harness-claude';
import type { AgentAdapter, HostServices } from '@atc/plugin-api';
import { buildHarnessPlugins } from '../plugins/build-harness-plugins';

export function buildAgentAdapters(
  config: Config,
  host: HostServices,
  options: ClaudeAdapterOptions = {},
): AgentAdapter[] {
  const plugins = buildHarnessPlugins(options);
  const context = { authProfiles: config.authProfiles };

  return config.agents.map((entry): AgentAdapter => {
    const plugin = plugins.find((candidate) => candidate.id === entry.kind);

    if (plugin === undefined) {
      throw new Error(`no harness plugin owns kind ${entry.kind}`);
    }

    return plugin.create({ entry, warnings: [] }, host, context);
  });
}
