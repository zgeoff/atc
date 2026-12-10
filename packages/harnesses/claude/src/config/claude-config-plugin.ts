import type { AgentConfigPlugin } from '@atc/config';
import { buildAgentEntrySchema } from '@atc/config';
import { CLAUDE_OPTION_VALUES } from './claude-option-values';
import { readClaudeEntry } from './read-claude-entry';

const CLAUDE_FIELDS = ['settings', 'baseURL', 'apiKeyHelper', 'auth', 'pluginDirs'];

export const CLAUDE_CONFIG_PLUGIN: AgentConfigPlugin = {
  id: 'claude',
  configFields: CLAUDE_FIELDS,
  configSchema: (context) =>
    buildAgentEntrySchema(
      {
        kind: 'claude',
        fields: CLAUDE_FIELDS,
        defaultLabel: 'Claude',
        optionValues: CLAUDE_OPTION_VALUES,
        read: readClaudeEntry,
      },
      context,
    ),
};
