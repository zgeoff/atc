import { configFile, loadConfig } from '@atc/config';
import type { Config } from '@atc/config';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';
import { SHIPPED_LEGACY_BROKER_PLACEHOLDERS } from './shipped-legacy-broker-placeholders';

export function loadShippedConfig(
  file?: string,
  paths: { readonly home?: string; readonly state?: string } = {},
): Config {
  return loadConfig(SHIPPED_HARNESS_PLUGINS, file ?? configFile, {
    ...paths,
    legacyBrokerPlaceholders: SHIPPED_LEGACY_BROKER_PLACEHOLDERS,
  });
}
