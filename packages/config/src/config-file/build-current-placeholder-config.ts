import { BROKER_PLACEHOLDER, isRecord } from '@atc/core';

// The config migration reads the gateways placeholder path, so that entry must stay in this list.
const PLACEHOLDER_FIELDS: readonly (readonly string[])[] = [
  ['authProfiles', '*', 'env', '*'],
  ['agents', '*', 'auth', 'placeholderEnv', '*'],
  ['gateways', '*', 'auth', 'placeholderEnv', '*'],
];

interface PlaceholderReplacement {
  readonly config: Record<string, unknown>;

  readonly warning: string | null;
}

export function buildCurrentPlaceholderConfig(
  config: Readonly<Record<string, unknown>>,
  legacyPlaceholders: readonly string[],
): PlaceholderReplacement {
  const found: string[] = [];

  const onFound = (legacy: string): void => {
    found.push(legacy);
  };

  const current: Record<string, unknown> = { ...config };

  for (const [key, ...rest] of PLACEHOLDER_FIELDS) {
    if (key !== undefined && Object.hasOwn(current, key)) {
      current[key] = buildCurrentField(current[key], rest, legacyPlaceholders, onFound);
    }
  }

  const [first] = found;

  return {
    config: current,
    warning:
      first === undefined
        ? null
        : `config.json holds the placeholder ${first}, which atc reads as ${BROKER_PLACEHOLDER}; write ${BROKER_PLACEHOLDER} instead, since a later release stops reading the old value`,
  };
}

function buildCurrentField(
  value: unknown,
  path: readonly string[],
  legacyPlaceholders: readonly string[],
  onFound: (legacy: string) => void,
): unknown {
  const [key, ...rest] = path;

  if (key === undefined) {
    if (typeof value !== 'string' || !legacyPlaceholders.includes(value)) {
      return value;
    }

    onFound(value);

    return BROKER_PLACEHOLDER;
  }

  if (!isRecord(value) || Array.isArray(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      key === '*' || key === name
        ? buildCurrentField(item, rest, legacyPlaceholders, onFound)
        : item,
    ]),
  );
}
