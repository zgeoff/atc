import type { ConfigMigrationResult, ConfigRename } from './types';

const REMOVED_KEYS: ReadonlySet<string> = new Set(['resumeInterruptedTurns']);

export function migrateRemovedKeys(
  config: Readonly<Record<string, unknown>>,
): ConfigMigrationResult {
  const kept = Object.entries(config).filter(([key]) => !REMOVED_KEYS.has(key));
  const removed = Object.keys(config).filter((key) => REMOVED_KEYS.has(key));

  return {
    kind: 'migrated',
    config: Object.fromEntries(kept),
    renames: removed.map((from): ConfigRename => ({ from, to: null })),
    leftOut: [],
  };
}
