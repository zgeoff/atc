import type { AgentConfigPlugin, AgentOptionValues } from '@atc/config';
import { buildAgentEntrySchema } from '@atc/config';
import { PI_PERMISSION_MODES, PI_THINKING_LEVELS } from './constants';
import { readPiEntry } from './read-pi-entry';

const PI_FIELDS = ['auth', 'apiKeyHelper'];

const PI_OPTION_VALUES: AgentOptionValues = {
  permissionModes: PI_PERMISSION_MODES,
  effortLevels: PI_THINKING_LEVELS,
};

export const PI_CONFIG_PLUGIN: AgentConfigPlugin = {
  id: 'pi',
  configFields: PI_FIELDS,
  configSchema: (context) =>
    buildAgentEntrySchema(
      {
        kind: 'pi',
        fields: PI_FIELDS,
        defaultLabel: 'pi',
        optionValues: PI_OPTION_VALUES,
        read: readPiEntry,
      },
      context,
    ),
};
