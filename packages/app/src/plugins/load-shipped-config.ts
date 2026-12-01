import { configFile, loadConfig } from '@atc/config';
import type { Config } from '@atc/config';
import { runConfigMigrate } from '../config/run-config-migrate';
import type { ConfigMigrateIO } from '../config/run-config-migrate';
import { SHIPPED_LEGACY_BROKER_PLACEHOLDERS } from './shipped-execution-plugins';
import { SHIPPED_HARNESS_PLUGINS } from './shipped-harness-plugins';

export function loadShippedConfig(
  file?: string,
  paths: { readonly home?: string; readonly state?: string } = {},
): Config {
  return loadConfig(SHIPPED_HARNESS_PLUGINS, file ?? configFile, {
    ...paths,
    legacyBrokerPlaceholders: SHIPPED_LEGACY_BROKER_PLACEHOLDERS,
  });
}

export function runShippedConfigMigrate(
  file: string | null,
  write: boolean,
  io?: ConfigMigrateIO,
): number {
  return runConfigMigrate(file ?? configFile, write, SHIPPED_LEGACY_BROKER_PLACEHOLDERS, io);
}

export function buildShippedDaemonOptions<T extends object>(
  options: T,
): T & { readonly legacyBrokerPlaceholders: readonly string[] } {
  return { ...options, legacyBrokerPlaceholders: SHIPPED_LEGACY_BROKER_PLACEHOLDERS };
}
