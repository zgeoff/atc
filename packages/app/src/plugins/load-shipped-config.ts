import { configFile, loadConfig } from '@atc/config';
import type { Config } from '@atc/config';
import { SHIPPED_LEGACY_BROKER_PLACEHOLDERS } from './shipped-execution-plugins';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';

export function loadShippedConfig(
  file?: string,
  options: {
    readonly home?: string;
    readonly state?: string;
    readonly writeMigration?: boolean;
  } = {},
): Config {
  return loadConfig(SHIPPED_HARNESS_PLUGINS, file ?? configFile, {
    ...options,
    legacyBrokerPlaceholders: SHIPPED_LEGACY_BROKER_PLACEHOLDERS,
  });
}
