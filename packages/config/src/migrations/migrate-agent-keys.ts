import { isRecord } from '@atc/core';
import { formatConfigConflict } from './format-config-conflict';
import type { ConfigMigrationResult, ConfigRename } from './types';

const NEW_NAMES: ReadonlyMap<string, string> = new Map([
  ['claudeBin', 'agents.claude.bin'],
  ['claudeArgs', 'agents.claude.args'],
  ['claudeAuth', 'agents.claude.auth'],
  ['grokBin', 'agents.grok.bin'],
  ['grokArgs', 'agents.grok.args'],
  ['codexBin', 'agents.codex.bin'],
  ['codexArgs', 'agents.codex.args'],
  ['gateways', 'agents'],
]);

export function migrateAgentKeys(config: Readonly<Record<string, unknown>>): ConfigMigrationResult {
  const present = Object.keys(config).filter((key) => NEW_NAMES.has(key));

  if (present.length === 0) {
    return { kind: 'migrated', config, renames: [], leftOut: [] };
  }

  if (Object.hasOwn(config, 'agents')) {
    return { kind: 'conflict', detail: formatConfigConflict(present, 'agents') };
  }

  const claude = buildLaunchFields('claude', config);
  const grok = buildLaunchFields('grok', config);
  const codex = buildLaunchFields('codex', config);
  const auth = config['claudeAuth'] ?? undefined;
  const gateways = buildGatewayEntries(config['gateways'], claude.fields);

  // the old keys always offered all three built-in agents
  const agents = Object.fromEntries([
    ['claude', { ...claude.fields, ...(auth === undefined ? {} : { auth }) }],
    ['grok', grok.fields],
    ['codex', codex.fields],
    ...gateways.entries,
  ]);

  return {
    kind: 'migrated',
    config: Object.fromEntries(
      Object.entries(config).flatMap(([key, value]) => {
        if (!NEW_NAMES.has(key)) {
          return [[key, value]];
        }

        return key === present[0] ? [['agents', agents]] : [];
      }),
    ),
    renames: present.map((from): ConfigRename => ({ from, to: NEW_NAMES.get(from) ?? null })),
    leftOut: [...claude.leftOut, ...grok.leftOut, ...codex.leftOut, ...gateways.leftOut],
  };
}

interface LaunchFields {
  readonly fields: { readonly bin?: string; readonly args?: readonly string[] };
  readonly leftOut: readonly string[];
}

// An old config file often holds the defaults themselves, which an `agents` entry leaves unset.
function buildLaunchFields(
  id: 'claude' | 'grok' | 'codex',
  config: Readonly<Record<string, unknown>>,
): LaunchFields {
  const bin = config[`${id}Bin`] ?? id;
  const args = config[`${id}Args`] ?? [];
  const hasBin = typeof bin === 'string' && bin !== '';
  const list: readonly unknown[] = Array.isArray(args) ? args : [];
  const strings = list.filter((arg): arg is string => typeof arg === 'string');

  return {
    fields: {
      ...(hasBin && bin !== id ? { bin } : {}),
      ...(strings.length > 0 ? { args: strings } : {}),
    },
    leftOut: [
      ...(hasBin ? [] : [`${id}Bin is left out: it is not a non-empty string`]),
      ...(Array.isArray(args) ? [] : [`${id}Args is left out: it is not an array of strings`]),
      ...(strings.length === list.length
        ? []
        : [`each value in ${id}Args that is not a string is left out`]),
    ],
  };
}

// The fields that a `gateways` entry took. An `agents` entry takes more, so a field that the old
// entry ignored would start to act if it moved.
const GATEWAY_FIELDS: ReadonlySet<string> = new Set([
  'label',
  'mark',
  'baseURL',
  'bin',
  'args',
  'apiKeyHelper',
  'env',
  'settings',
  'auth',
]);

const BUILT_IN_IDS: ReadonlySet<string> = new Set(['claude', 'grok', 'codex']);

interface GatewayEntries {
  readonly entries: readonly (readonly [string, Readonly<Record<string, unknown>>])[];
  readonly leftOut: readonly string[];
}

function buildGatewayEntries(raw: unknown, claude: LaunchFields['fields']): GatewayEntries {
  if (raw === undefined || raw === null) {
    return { entries: [], leftOut: [] };
  }

  if (!isRecord(raw) || Array.isArray(raw)) {
    return { entries: [], leftOut: ['gateways is left out: it is not an object'] };
  }

  const entries: (readonly [string, Readonly<Record<string, unknown>>])[] = [];
  const leftOut: string[] = [];

  for (const [id, entry] of Object.entries(raw)) {
    if (BUILT_IN_IDS.has(id)) {
      leftOut.push(`gateways.${id} is left out: its id is the built-in agent ${id}`);
    } else if (
      !isRecord(entry) ||
      typeof entry['baseURL'] !== 'string' ||
      entry['baseURL'] === ''
    ) {
      // without its endpoint, the entry would start plain Claude under the gateway's name
      leftOut.push(`gateways.${id} is left out: it has no baseURL`);
    } else {
      const fields = Object.entries(entry);
      const taken = fields.filter(([name]) => GATEWAY_FIELDS.has(name));

      entries.push([id, { kind: 'claude', ...claude, ...Object.fromEntries(taken) }]);

      leftOut.push(
        ...fields
          .filter(([name]) => !GATEWAY_FIELDS.has(name))
          .map(([name]) => `gateways.${id}.${name} is left out: gateways never read it`),
      );
    }
  }

  return { entries, leftOut };
}
