import { PERMISSION_MODES } from '@atcx/contract';
import type { AgentConfigPlugin } from '../index';
import { buildAgentEntrySchema } from '../index';

// No stand-in checks a kind's auth; a test that needs that check takes the
// real plugin from its harness package.
export function buildStubHarnessPlugins(): AgentConfigPlugin[] {
  const claudeFields = ['settings', 'baseURL', 'apiKeyHelper', 'auth', 'pluginDirs'];
  const codexFields = ['auth', 'appServer'];

  return [
    {
      id: 'claude',
      configFields: claudeFields,
      configSchema: (context) =>
        buildAgentEntrySchema(
          {
            kind: 'claude',
            fields: claudeFields,
            defaultLabel: 'Claude',
            optionValues: {
              permissionModes: PERMISSION_MODES,
              effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
            },
          },
          context,
        ),
    },
    {
      id: 'grok',
      configFields: [],
      configSchema: (context) =>
        buildAgentEntrySchema(
          {
            kind: 'grok',
            fields: [],
            defaultLabel: 'Grok',
            optionValues: {
              permissionModes: PERMISSION_MODES,
              effortLevels: ['low', 'medium', 'high', 'xhigh'],
            },
          },
          context,
        ),
    },
    {
      id: 'codex',
      configFields: codexFields,
      configSchema: (context) =>
        buildAgentEntrySchema(
          {
            kind: 'codex',
            fields: codexFields,
            defaultLabel: 'Codex',
            optionValues: { permissionModes: ['default', 'bypassPermissions'], effortLevels: null },
          },
          context,
        ),
    },
    {
      id: 'pi',
      configFields: ['auth', 'apiKeyHelper'],
      configSchema: (context) =>
        buildAgentEntrySchema(
          {
            kind: 'pi',
            fields: ['auth', 'apiKeyHelper'],
            defaultLabel: 'pi',
            optionValues: {
              permissionModes: ['dontAsk', 'bypassPermissions', 'plan'],
              effortLevels: ['off', 'low', 'medium', 'high', 'xhigh'],
            },
          },
          context,
        ),
    },
  ];
}
