export interface ConfigMigrationContext {
  // placeholders that earlier releases wrote for a credential the broker supplies
  readonly legacyBrokerPlaceholders: readonly string[];
}

// `to` is null for a setting that atc stopped reading.
export interface ConfigRename {
  readonly from: string;
  readonly to: string | null;
}

export type ConfigMigrationResult =
  | {
      readonly kind: 'migrated';
      readonly config: Readonly<Record<string, unknown>>;

      // empty when the file already holds every setting under its current name
      readonly renames: readonly ConfigRename[];

      // one line for each value the new form has no place for; a line never holds the value
      readonly leftOut: readonly string[];
    }
  | { readonly kind: 'conflict'; readonly detail: string };

export type ConfigMigration = (
  config: Readonly<Record<string, unknown>>,
  context: ConfigMigrationContext,
) => ConfigMigrationResult;
