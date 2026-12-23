import type { ConfigMigrationReport } from '@atc/config';
import { match } from 'ts-pattern';

export function formatConfigMigration(migration: ConfigMigrationReport): string[] {
  const renames = migration.renames
    .map((rename) =>
      rename.to === null ? `${rename.from} is dropped` : `${rename.from} is now ${rename.to}`,
    )
    .join(', ');

  return match(migration.write)
    .with({ kind: 'written' }, (write) => [
      `config.json is updated to the current setting names: ${renames}; the old file is kept at ${write.backup}`,
      ...migration.leftOut,
    ])
    .with({ kind: 'failed' }, (write) => [
      `config.json uses old setting names, and atc reads them as the current ones because it cannot update the file (${write.cause}): ${renames}`,
      ...migration.leftOut,
    ])
    .with({ kind: 'rewritten' }, { kind: 'superseded' }, null, () => [])
    .exhaustive();
}
