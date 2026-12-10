import type { AgentConfigPlugin } from '@atc/config';
import { buildAgentEntrySchema } from '@atc/config';
import { CODEX_OPTION_VALUES } from './codex-option-values';
import { readCodexEntry } from './read-codex-entry';

const CODEX_FIELDS = ['auth', 'appServer'];

export const CODEX_CONFIG_PLUGIN: AgentConfigPlugin = {
  id: 'codex',
  configFields: CODEX_FIELDS,
  configSchema: (context) =>
    buildAgentEntrySchema(
      {
        kind: 'codex',
        fields: CODEX_FIELDS,
        defaultLabel: 'Codex',
        optionValues: CODEX_OPTION_VALUES,
        read: readCodexEntry,
      },
      context,
    ),
};
