import { configFile } from '@atc/config';
import type { Config } from '@atc/config';
import { loadShippedConfig } from '../plugins/load-shipped-config';
import { formatConfigMigration } from './format-config-migration';

// A command that boots the daemon calls this first, since that daemon has no log to report a
// migration in.
export function loadReportedConfig(writeLine: (line: string) => void): Config {
  const config = loadShippedConfig(configFile, { writeMigration: true });

  if (config.migration !== null) {
    for (const line of formatConfigMigration(config.migration)) {
      writeLine(`atc: config: ${line}`);
    }
  }

  return config;
}
