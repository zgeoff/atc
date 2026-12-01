import { configFile } from '@atc/config';
import { runConfigMigrate } from '../config/run-config-migrate';
import type { ConfigMigrateIO } from '../config/types';
import { SHIPPED_LEGACY_BROKER_PLACEHOLDERS } from './shipped-legacy-broker-placeholders';

export function runShippedConfigMigrate(
  file: string | null,
  write: boolean,
  io?: ConfigMigrateIO,
): number {
  return runConfigMigrate(file ?? configFile, write, SHIPPED_LEGACY_BROKER_PLACEHOLDERS, io);
}
