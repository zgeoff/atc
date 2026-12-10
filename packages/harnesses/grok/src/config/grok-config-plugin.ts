import type { AgentConfigPlugin } from '@atc/config';
import { buildAgentEntrySchema } from '@atc/config';
import { GROK_OPTION_VALUES } from './grok-option-values';

export const GROK_CONFIG_PLUGIN: AgentConfigPlugin = {
  id: 'grok',
  configFields: [],
  configSchema: (context) =>
    buildAgentEntrySchema(
      { kind: 'grok', fields: [], defaultLabel: 'Grok', optionValues: GROK_OPTION_VALUES },
      context,
    ),
};
