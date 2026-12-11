import type { HarnessPlugin } from '@atc/config';
import type { AgentAdapter } from '@atc/plugin-api';
import { definePlugin } from '@atc/plugin-api';
import { PI_CONFIG_PLUGIN } from './config/pi-config-plugin';
import { createPiAdapter } from './create-pi-adapter';

// readTranscript reads a session's transcript from the store the daemon keeps for it.
export function buildPiPlugin(readTranscript?: AgentAdapter['readTranscript']): HarnessPlugin {
  return definePlugin({
    kind: 'harness',
    ...PI_CONFIG_PLUGIN,
    create: (config, host, context) =>
      createPiAdapter(config.entry, host.atcArgv, context.authProfiles, readTranscript),
  });
}
