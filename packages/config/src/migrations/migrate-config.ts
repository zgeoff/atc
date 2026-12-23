import { match } from 'ts-pattern';
import { migrateAgentKeys } from './migrate-agent-keys';
import { migrateBrokerPlaceholders } from './migrate-broker-placeholders';
import { migrateRemovedKeys } from './migrate-removed-keys';
import { migrateSourceKeys } from './migrate-source-keys';
import type { ConfigMigration, ConfigMigrationContext, ConfigMigrationResult } from './types';

// Append each new migration, since a later one reads what an earlier one wrote.
const MIGRATIONS: readonly ConfigMigration[] = [
  migrateAgentKeys,
  migrateSourceKeys,
  migrateRemovedKeys,
  migrateBrokerPlaceholders,
];

export function migrateConfig(
  config: Readonly<Record<string, unknown>>,
  context: ConfigMigrationContext,
): ConfigMigrationResult {
  return MIGRATIONS.reduce<ConfigMigrationResult>(
    (result, migrate) =>
      match(result)
        .with({ kind: 'conflict' }, (conflict) => conflict)
        .with({ kind: 'migrated' }, (earlier) =>
          match(migrate(earlier.config, context))
            .with({ kind: 'conflict' }, (conflict) => conflict)
            .with({ kind: 'migrated' }, (later) => ({
              ...later,
              renames: [...earlier.renames, ...later.renames],
              leftOut: [...earlier.leftOut, ...later.leftOut],
            }))
            .exhaustive(),
        )
        .exhaustive(),
    { kind: 'migrated', config, renames: [], leftOut: [] },
  );
}
