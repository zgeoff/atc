import { isRecord } from '@atc/core';
import { GITHUB_OWNER_PATTERN } from '../sources/github-owner-pattern';
import { formatConfigConflict } from './format-config-conflict';
import type { ConfigMigrationResult, ConfigRename } from './types';

const OLD_WORKSPACE_NAMES: ReadonlyMap<string, ConfigRename> = new Map([
  ['githubOwner', { from: 'workspaces.githubOwner', to: 'sources.github.owner' }],
  ['sources', { from: 'workspaces.sources', to: 'sources' }],
]);

export function migrateSourceKeys(
  config: Readonly<Record<string, unknown>>,
): ConfigMigrationResult {
  const renames = collectRenames(config);

  if (renames.length === 0) {
    return { kind: 'migrated', config, renames: [], leftOut: [] };
  }

  if (Object.hasOwn(config, 'sources')) {
    return {
      kind: 'conflict',
      detail: formatConfigConflict(
        renames.map((rename) => rename.from),
        'sources',
      ),
    };
  }

  const built = buildSources(config);
  const entries: [string, unknown][] = [];

  for (const [key, value] of Object.entries(config)) {
    const old = key === 'dirs' || (key === 'workspaces' && collectOldNames(value).length > 0);

    if (!old) {
      entries.push([key, value]);
      continue;
    }

    if (!entries.some(([name]) => name === 'sources')) {
      entries.push(['sources', built.sources]);
    }

    if (key === 'workspaces' && isRecord(value)) {
      const kept = Object.entries(value).filter(([name]) => !OLD_WORKSPACE_NAMES.has(name));

      if (kept.length > 0) {
        entries.push([key, Object.fromEntries(kept)]);
      }
    }
  }

  return { kind: 'migrated', config: Object.fromEntries(entries), renames, leftOut: built.leftOut };
}

function collectRenames(config: Readonly<Record<string, unknown>>): ConfigRename[] {
  return Object.entries(config).flatMap(([key, value]) => {
    if (key === 'dirs') {
      return [{ from: 'dirs', to: 'sources.dirs' }];
    }

    return key === 'workspaces' ? collectOldNames(value) : [];
  });
}

function collectOldNames(workspaces: unknown): ConfigRename[] {
  return isRecord(workspaces) && !Array.isArray(workspaces)
    ? Object.keys(workspaces).flatMap((name) => OLD_WORKSPACE_NAMES.get(name) ?? [])
    : [];
}

// The order the old names gave when `workspaces.sources` held no list.
const DEFAULT_ORDER: readonly string[] = ['dirs', 'github', 'git'];

interface BuiltSources {
  readonly sources: Readonly<Record<string, unknown>>;
  readonly leftOut: readonly string[];
}

function buildSources(config: Readonly<Record<string, unknown>>): BuiltSources {
  const workspaces = isRecord(config['workspaces']) ? config['workspaces'] : {};
  const order = workspaces['sources'];
  const owner = workspaces['githubOwner'] ?? undefined;
  const dirs = isRecord(config['dirs']) ? config['dirs'] : {};
  const roots = dirs['roots'] ?? [];
  const listed: readonly unknown[] = Array.isArray(roots) ? roots : [];
  const usable = listed.filter((root) => typeof root === 'string' && root !== '');
  const hasOwner = typeof owner === 'string' && GITHUB_OWNER_PATTERN.test(owner);
  const ids = isIDList(order) ? new Set(order) : new Set(DEFAULT_ORDER);
  const leftOut: string[] = [];

  if (owner !== undefined && !hasOwner) {
    leftOut.push('workspaces.githubOwner is left out: it is not a GitHub account or organization');
  } else if (hasOwner && !ids.has('github')) {
    leftOut.push('workspaces.githubOwner is left out: workspaces.sources does not list github');
  }

  if (order !== undefined && order !== null && !isIDList(order)) {
    leftOut.push('workspaces.sources is left out: it is not an array of source ids');
  }

  for (const name of Object.keys(dirs)) {
    if (name !== 'roots') {
      leftOut.push(`dirs.${name} is left out: sources.dirs holds only roots`);
    }
  }

  if (usable.length > 0 && !ids.has('dirs')) {
    leftOut.push('dirs.roots is left out: workspaces.sources does not list dirs');
  } else if (!Array.isArray(roots)) {
    leftOut.push('dirs.roots is left out: it is not an array of strings');
  } else if (usable.length < listed.length) {
    leftOut.push('each value in dirs.roots that is not a non-empty string is left out');
  }

  const known = new Map<string, Readonly<Record<string, unknown>>>([
    ['dirs', usable.length > 0 ? { roots: usable } : {}],
    ['github', hasOwner ? { owner } : {}],
    ['git', {}],
  ]);

  const sources = [...ids].flatMap((id) => {
    const entry = known.get(id);

    if (entry === undefined) {
      leftOut.push(`'${id}' in workspaces.sources is left out: atc offers no such source`);

      return [];
    }

    return [[id, entry] as const];
  });

  return { sources: Object.fromEntries(sources), leftOut };
}

function isIDList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && id !== '');
}
