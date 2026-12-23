import { BROKER_PLACEHOLDER, isRecord } from '@atc/core';
import type { ConfigMigrationContext, ConfigMigrationResult, ConfigRename } from './types';

const PLACEHOLDER_FIELDS: readonly (readonly string[])[] = [
  ['authProfiles', '*', 'env', '*'],
  ['agents', '*', 'auth', 'placeholderEnv', '*'],
];

export function migrateBrokerPlaceholders(
  config: Readonly<Record<string, unknown>>,
  context: ConfigMigrationContext,
): ConfigMigrationResult {
  const found = new Set<string>();

  const current = Object.fromEntries(
    Object.entries(config).map(([key, value]) => [
      key,
      PLACEHOLDER_FIELDS.filter(([section]) => section === key).reduce(
        (section, [, ...path]) =>
          buildCurrentField(section, path, context.legacyBrokerPlaceholders, found),
        value,
      ),
    ]),
  );

  return {
    kind: 'migrated',
    config: current,
    renames: [...found].map((from): ConfigRename => ({ from, to: BROKER_PLACEHOLDER })),
    leftOut: [],
  };
}

function buildCurrentField(
  value: unknown,
  path: readonly string[],
  legacyPlaceholders: readonly string[],
  found: Set<string>,
): unknown {
  const [key, ...rest] = path;

  if (key === undefined) {
    if (typeof value !== 'string' || !legacyPlaceholders.includes(value)) {
      return value;
    }

    found.add(value);

    return BROKER_PLACEHOLDER;
  }

  if (!isRecord(value) || Array.isArray(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      key === '*' || key === name ? buildCurrentField(item, rest, legacyPlaceholders, found) : item,
    ]),
  );
}
