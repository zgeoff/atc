import type { HarnessPlugin } from '@atc/config';
import { definePlugin } from '@atc/plugin-api';
import { PI_CONFIG_PLUGIN } from './config/pi-config-plugin';
import { createPiAdapter } from './create-pi-adapter';

export const PI_PLUGIN: HarnessPlugin = definePlugin({
  kind: 'harness',
  ...PI_CONFIG_PLUGIN,
  create: (config, host) => createPiAdapter(config.entry, host.atcArgv),
});
