import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentID } from '@atc/core';
import { isRecord } from '@atc/core';
import type { AuthProfile } from '@atc/plugin-api';
import { CONFIG_FILE_SCHEMA } from '@atcx/contract';
import { resolveHomeDir } from '@atcx/contract/light';
import { match } from 'ts-pattern';
import type { AgentConfigPlugin, AgentEntry } from '../agents/agent-entry';
import { collectAgents } from '../agents/collect-agents';
import { pickDefaultAgent } from '../agents/pick-default-agent';
import { collectAuthProfiles } from '../auth/collect-auth-profiles';
import { collectPrincipals } from '../auth/collect-principals';
import { collectHooks } from '../hooks/collect-hooks';
import type { HooksConfig } from '../hooks/collect-hooks';
import { configFile, stateDir } from '../host/constants';
import { migrateConfig } from '../migrations/migrate-config';
import type { ConfigMigrationContext, ConfigRename } from '../migrations/types';
import { writeMigratedConfig } from '../migrations/write-migrated-config';
import type { ConfigWrite } from '../migrations/write-migrated-config';
import { collectSources } from '../sources/collect-sources';
import type { SourceEntry } from '../sources/collect-sources';
import { DEFAULT_GIT_TRANSPORTS } from '../sources/default-git-transports';
import { collectRemoteDaemons } from '../targets/collect-remote-daemons';
import type { RemoteDaemon } from '../targets/collect-remote-daemons';
import { collectTargets } from '../targets/collect-targets';
import type { TargetConfig, TargetConfigError } from '../targets/collect-targets';
import { LOCAL_TARGET } from '../targets/local-target';
import { collectWorkspacesConfig } from '../workspaces/collect-workspaces-config';
import type { WorkspacesConfig } from '../workspaces/collect-workspaces-config';
import { formatJSONKind } from './format-json-kind';

export interface Config {
  agents: readonly AgentEntry[];
  agentErrors: readonly string[];

  defaultAgent: AgentID;

  sources: readonly SourceEntry[];
  sourceErrors: readonly string[];
  workspaces: WorkspacesConfig;

  authProfiles: ReadonlyMap<string, AuthProfile>;
  authProfileErrors: readonly string[];
  hooks: HooksConfig;
  leader: LeaderKey;

  targets: readonly TargetConfig[];
  defaultTarget: string | null;

  targetErrors: readonly TargetConfigError[];

  // The targets each principal may use: null when the config has no
  // principals, which leaves every principal the implicit local target.
  principals: ReadonlyMap<string, readonly string[]> | null;
  principalErrors: readonly string[];

  workspaceErrors: readonly string[];

  daemons: ReadonlyMap<string, RemoteDaemon>;
  daemonErrors: readonly string[];

  restoreFleetOnRestart: boolean;

  // false turns off the TUI's decorative motion; spinners keep turning
  animations: boolean;

  // the keys the TUI's text fields and picker lists take
  keymap: Keymap;
  keymapErrors: readonly string[];

  // where the session list's `g` key starts
  list: { readonly grouping: 'flat' | 'repo' | 'place' };

  // null when the file already holds every setting under its current name
  migration: ConfigMigrationReport | null;
}

export interface ConfigMigrationReport {
  readonly renames: readonly ConfigRename[];
  readonly leftOut: readonly string[];

  // null when the caller did not ask the loader to write the file
  readonly write: ConfigWrite | null;
}

export type Keymap = 'vim' | 'standard';

interface LeaderKey {
  readonly code: number;
  readonly label: string;
}

const DEFAULTS: Omit<
  Config,
  'agents' | 'agentErrors' | 'defaultAgent' | 'sources' | 'sourceErrors'
> = {
  workspaces: {
    gitTransports: DEFAULT_GIT_TRANSPORTS,
    root: null,
    targetRoots: new Map(),
    cleanup: { enabled: true, check: 'unpushed' },
    gitCredentials: new Map(),
  },
  authProfiles: new Map(),
  authProfileErrors: [],
  hooks: {},
  leader: { code: 0, label: '^Space' },
  targets: [LOCAL_TARGET],
  defaultTarget: LOCAL_TARGET.id,
  targetErrors: [],
  principals: null,
  principalErrors: [],
  workspaceErrors: [],
  daemons: new Map(),
  daemonErrors: [],
  restoreFleetOnRestart: true,
  animations: true,
  keymap: 'vim',
  keymapErrors: [],
  list: { grouping: 'flat' },
  migration: null,
};

interface ConfigContext extends ConfigMigrationContext {
  readonly home?: string;
  readonly state?: string;

  // Only a caller that reports `migration` asks for this, so no file changes unannounced.
  readonly writeMigration?: boolean;
}

export function loadConfig(
  plugins: readonly AgentConfigPlugin[],
  file: string,
  context: ConfigContext,
): Config {
  const state = context.state ?? stateDir;

  // Every atc process writes under the state directory; a failure here
  // comes back from the first write into it. It may hold the daemon's
  // sockets, so each directory this creates is its owner's alone.
  try {
    mkdirSync(state, { recursive: true, mode: 0o700 });
  } catch {}

  let text: string;

  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    const code: unknown = error instanceof Error ? Reflect.get(error, 'code') : undefined;

    if (code !== 'ENOENT') {
      const detail = typeof code === 'string' ? code : 'the file could not be read';

      return buildUnusableConfig(plugins, 'config_unreadable', file, detail);
    }

    tryWriteDefaultConfig(file);

    return buildDefaultConfig(plugins);
  }

  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    // The parser's own message can quote the file's text, so the detail is
    // a fixed phrase instead.
    return buildUnusableConfig(plugins, 'config_malformed', file, 'the file is not valid JSON');
  }

  const parsed = parseMigratedConfig(plugins, raw, file, context);

  if (
    parsed.migrated === null ||
    parsed.config.migration === null ||
    context.writeMigration !== true
  ) {
    return parsed.config;
  }

  return {
    ...parsed.config,
    migration: {
      ...parsed.config.migration,
      write: writeMigratedConfig(file, text, parsed.migrated),
    },
  };
}

const FIRST_RUN_AGENTS = { claude: {} };
const FIRST_RUN_SOURCES = { dirs: { roots: [] }, github: {}, git: {} };

function buildDefaultConfig(plugins: readonly AgentConfigPlugin[]): Config {
  const registry = collectAgents(FIRST_RUN_AGENTS, new Map(), plugins);
  const sources = collectSources(FIRST_RUN_SOURCES);

  return {
    agents: registry.agents,
    agentErrors: registry.errors,
    defaultAgent: pickDefaultAgent(registry.agents),
    sources: sources.sources,
    sourceErrors: sources.errors,
    ...DEFAULTS,
  };
}

function buildUnusableConfig(
  plugins: readonly AgentConfigPlugin[],
  problem: 'config_malformed' | 'config_unreadable',
  path: string,
  detail: string,
): Config {
  return {
    ...buildDefaultConfig(plugins),
    targets: [],
    defaultTarget: null,
    targetErrors: [{ scope: 'config', problem, path, detail }],
    principals: new Map(),
  };
}

// Writing the config in place lets a process starting at the same moment read half a file.
// link() publishes the staged copy whole and fails if the file already exists, where rename()
// would overwrite a config another process wrote after this one checked.
function tryWriteDefaultConfig(file: string): void {
  const staged = `${file}.${process.pid}.tmp`;

  try {
    mkdirSync(dirname(file), { recursive: true });

    try {
      writeFileSync(staged, renderDefaultConfig(), { flag: 'wx' });
      linkSync(staged, file);
    } finally {
      rmSync(staged, { force: true });
    }
  } catch {}
}

export function renderDefaultConfig(): string {
  const {
    authProfiles: _authProfiles,
    authProfileErrors: _authProfileErrors,
    targets: _targets,
    defaultTarget: _default,
    targetErrors: _errors,
    principals: _principals,
    principalErrors: _principalErrors,
    workspaceErrors: _workspaceErrors,
    daemons: _daemons,
    daemonErrors: _daemonErrors,
    keymapErrors: _keymapErrors,
    migration: _migration,
    workspaces,
    ...written
  } = DEFAULTS;

  // JSON.stringify writes a Map as {}, so the target roots go into the file as a plain object
  // keyed by target id.
  const { targetRoots, gitCredentials: _gitCredentials, ...rest } = workspaces;

  return `${JSON.stringify(
    {
      agents: FIRST_RUN_AGENTS,
      sources: FIRST_RUN_SOURCES,
      ...written,
      workspaces: { ...rest, targets: Object.fromEntries(targetRoots) },
    },
    null,
    2,
  )}\n`;
}

export function parseConfig(
  plugins: readonly AgentConfigPlugin[],
  raw: unknown,
  file: string = configFile,
  context: Partial<Pick<ConfigContext, 'home' | 'legacyBrokerPlaceholders'>> = {},
): Config {
  return parseMigratedConfig(plugins, raw, file, context).config;
}

interface ParsedConfig {
  readonly config: Config;

  // the file's own JSON under the current names, or null when nothing in it moved
  readonly migrated: Readonly<Record<string, unknown>> | null;
}

function parseMigratedConfig(
  plugins: readonly AgentConfigPlugin[],
  raw: unknown,
  file: string,
  context: Partial<Pick<ConfigContext, 'home' | 'legacyBrokerPlaceholders'>>,
): ParsedConfig {
  const refuse = (detail: string): ParsedConfig => ({
    config: buildUnusableConfig(plugins, 'config_malformed', file, detail),
    migrated: null,
  });

  if (!isRecord(raw) || Array.isArray(raw)) {
    return refuse(`the root is ${formatJSONKind(raw)}, not an object`);
  }

  const home = context.home ?? resolveHomeDir();
  const legacyBrokerPlaceholders = context.legacyBrokerPlaceholders ?? [];

  return match(migrateConfig(raw, { legacyBrokerPlaceholders }))
    .with({ kind: 'conflict' }, (conflict) => refuse(conflict.detail))
    .with({ kind: 'migrated' }, (result) => {
      const config = parseCurrentConfig(plugins, result.config, file, home);

      if (result.renames.length === 0) {
        return { config, migrated: null };
      }

      return {
        config: {
          ...config,
          migration: { renames: result.renames, leftOut: result.leftOut, write: null },
        },
        migrated: result.config,
      };
    })
    .exhaustive();
}

// The sources a file that sets none gets.
const DEFAULT_SOURCES = { dirs: {}, github: {}, git: {} };

function parseCurrentConfig(
  plugins: readonly AgentConfigPlugin[],
  current: Readonly<Record<string, unknown>>,
  file: string,
  home: string,
): Config {
  const parsed = CONFIG_FILE_SCHEMA.safeParse(current);

  if (!parsed.success) {
    return buildUnusableConfig(
      plugins,
      'config_malformed',
      file,
      'the file does not match the config schema',
    );
  }

  const sourceMap = Object.hasOwn(current, 'sources') ? parsed.data.sources : DEFAULT_SOURCES;
  const sources = collectSources(sourceMap, home);
  const workspaces = collectWorkspacesConfig(parsed.data.workspaces);
  const authProfiles = collectAuthProfiles(parsed.data.authProfiles);

  const agentMap = Object.hasOwn(current, 'agents')
    ? parsed.data.agents
    : Object.fromEntries(plugins.map((plugin) => [plugin.id, { kind: plugin.id }]));

  const registry = collectAgents(agentMap, authProfiles.profiles, plugins);
  const hooks = collectHooks(parsed.data.hooks, home);
  const targets = collectTargets(parsed.data.targets, parsed.data.defaultTarget);
  const principals = collectPrincipals(parsed.data.principals);
  const daemons = collectRemoteDaemons(parsed.data.daemons, home);

  const leader =
    (parsed.data.leader === undefined ? null : decodeLeader(parsed.data.leader)) ?? DEFAULTS.leader;

  return {
    agents: registry.agents,
    agentErrors: registry.errors,
    defaultAgent: pickDefaultAgent(registry.agents),
    sources: sources.sources,
    sourceErrors: sources.errors,
    workspaces: workspaces.workspaces,
    authProfiles: authProfiles.profiles,
    authProfileErrors: authProfiles.errors,
    hooks,
    leader,
    targets: targets.targets,
    defaultTarget: targets.defaultTarget,
    targetErrors: targets.errors,
    principals: principals.principals,
    principalErrors: principals.errors,
    workspaceErrors: workspaces.errors,
    daemons: daemons.daemons,
    daemonErrors: daemons.errors,
    restoreFleetOnRestart: parsed.data.restoreFleetOnRestart ?? DEFAULTS.restoreFleetOnRestart,
    animations: parsed.data.animations ?? DEFAULTS.animations,
    ...collectKeymap(current['keymap']),
    list: { grouping: pickListGrouping(parsed.data.list) },
    migration: null,
  };
}

function collectKeymap(keymap: unknown): Pick<Config, 'keymap' | 'keymapErrors'> {
  if (keymap === undefined) {
    return { keymap: DEFAULTS.keymap, keymapErrors: [] };
  }

  if (keymap === 'vim' || keymap === 'standard') {
    return { keymap, keymapErrors: [] };
  }

  return {
    keymap: DEFAULTS.keymap,
    keymapErrors: ['keymap must be "vim" or "standard"; the TUI uses "vim"'],
  };
}

function pickListGrouping(list: unknown): 'flat' | 'repo' | 'place' {
  const grouping = isRecord(list) ? list['grouping'] : undefined;

  return grouping === 'repo' || grouping === 'place' ? grouping : DEFAULTS.list.grouping;
}

// Control bytes the terminal needs for its own input: enter, tab, and esc
// as leaders would swallow ordinary typing.
const RESERVED_CODES = new Set([0x09, 0x0d, 0x1b]);

function decodeLeader(name: string): LeaderKey | null {
  const matched = /^ctrl-(?<key>.+)$/iu.exec(name.trim().toLowerCase());
  const key = matched?.groups?.['key'];

  if (key === undefined) {
    return null;
  }

  if (key === 'space') {
    return { code: 0, label: '^Space' };
  }

  let code: number | null = null;
  const cp = key.codePointAt(0);

  if (/^[a-z]$/u.test(key) && cp !== undefined) {
    code = cp - 96;
  } else if (key === '[') {
    code = 0x1b;
  } else if (key === '\\') {
    code = 0x1c;
  } else if (key === ']') {
    code = 0x1d;
  } else if (key === '^') {
    code = 0x1e;
  } else if (key === '_') {
    code = 0x1f;
  }

  if (code === null || RESERVED_CODES.has(code)) {
    return null;
  }

  return { code, label: `^${key.toUpperCase()}` };
}
