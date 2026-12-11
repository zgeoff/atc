import type { AuthProfile } from '@atc/plugin-api';
import { buildTelemetryEnv } from '../env/build-telemetry-env';

interface AuthRule {
  readonly host: string;
  readonly header: string;
  readonly scheme: 'bearer' | 'raw';
}

export interface ResolvedAuthSecret {
  readonly secret: string;
  readonly kind: AuthProfile['kind'];

  // empty for a github or github-app secret, whose rules the broker holds.
  readonly rules: readonly AuthRule[];

  // set only for a github-app secret
  readonly repos?: 'session' | 'all';
}

interface ResolvedTelemetry {
  readonly profile: string;
  readonly host: string;
}

interface ResolvedAuthProfiles {
  readonly profiles: readonly string[];
  readonly hosts: readonly string[];
  readonly secrets: readonly ResolvedAuthSecret[];
  readonly env: Readonly<Record<string, string>>;
  readonly envOwners: Readonly<Record<string, string>>;

  readonly telemetry: ResolvedTelemetry | null;
}

export interface AuthProfileProblem {
  readonly code: 'auth_profile_unknown' | 'auth_dependency_cycle' | 'auth_collision';
  readonly message: string;
}

export type AuthProfileResolution =
  | { readonly resolved: ResolvedAuthProfiles }
  | { readonly problem: AuthProfileProblem };

interface ProfileRule {
  readonly profile: AuthProfile;
  readonly rule: AuthRule;
}

export function resolveAuthProfiles(
  profiles: ReadonlyMap<string, AuthProfile>,
  selected: readonly string[],
): AuthProfileResolution {
  let reached: ReadonlyMap<string, AuthProfile> = new Map();

  for (const name of selected) {
    const next = collectReached(profiles, { name, from: null, path: [], reached });

    if (isAuthProfileProblem(next)) {
      return { problem: next };
    }

    reached = next;
  }

  const ordered = [...reached.values()].toSorted((left, right) =>
    left.name < right.name ? -1 : 1,
  );

  const byHost = new Map<string, ProfileRule>();
  const kinds = new Map<string, AuthProfile>();

  const env: Record<string, string> = {};
  const envOwners: Record<string, string> = {};
  let telemetry: ResolvedTelemetry | null = null;

  for (const profile of ordered) {
    if (
      profile.kind !== 'github' &&
      profile.kind !== 'github-app' &&
      profile.telemetry?.logs === true
    ) {
      if (telemetry !== null) {
        return {
          problem: {
            code: 'auth_collision',
            message: `profiles ${telemetry.profile} and ${profile.name} both set telemetry`,
          },
        };
      }

      telemetry = { profile: profile.name, host: profile.host };
    }

    const kindOwner = kinds.get(profile.secret);

    if (kindOwner === undefined) {
      kinds.set(profile.secret, profile);
    } else if (kindOwner.kind !== profile.kind) {
      return {
        problem: {
          code: 'auth_collision',
          message: `profiles ${kindOwner.name} and ${profile.name} bind secret ${profile.secret} as different kinds`,
        },
      };
    } else if (findRepos(kindOwner) !== findRepos(profile)) {
      return {
        problem: {
          code: 'auth_collision',
          message: `profiles ${kindOwner.name} and ${profile.name} grant secret ${profile.secret} for different repos`,
        },
      };
    }

    for (const [key, value] of Object.entries(profile.env)) {
      const owner = envOwners[key];

      if (owner === undefined) {
        env[key] = value;
        envOwners[key] = profile.name;
      } else if (env[key] !== value) {
        return {
          problem: {
            code: 'auth_collision',
            message: `profiles ${owner} and ${profile.name} set ${key} to different values`,
          },
        };
      }
    }

    for (const rule of getProfileRules(profile)) {
      const other = byHost.get(rule.host);

      if (other === undefined) {
        byHost.set(rule.host, { profile, rule });
      } else if (!hasSameRule(other, { profile, rule })) {
        return {
          problem: {
            code: 'auth_collision',
            message: `profiles ${other.profile.name} and ${profile.name} both send a credential to ${rule.host}`,
          },
        };
      }
    }
  }

  const taken =
    telemetry === null
      ? undefined
      : Object.keys(buildTelemetryEnv(telemetry.host)).find((key) => envOwners[key] !== undefined);

  if (telemetry !== null && taken !== undefined) {
    return {
      problem: {
        code: 'auth_collision',
        message: `profile ${envOwners[taken]} sets ${taken}, which the telemetry of profile ${telemetry.profile} sets`,
      },
    };
  }

  return {
    resolved: {
      profiles: ordered.map((profile) => profile.name),
      hosts: [...byHost.keys()].toSorted(),
      secrets: buildSecrets(ordered, [...byHost.values()]),
      env,
      envOwners,
      telemetry,
    },
  };
}

interface CollectReachedOptions {
  readonly name: string;
  readonly from: string | null;
  readonly path: readonly string[];
  readonly reached: ReadonlyMap<string, AuthProfile>;
}

function collectReached(
  profiles: ReadonlyMap<string, AuthProfile>,
  options: CollectReachedOptions,
): ReadonlyMap<string, AuthProfile> | AuthProfileProblem {
  const name = options.name;
  const path = options.path;

  if (path.includes(name)) {
    return {
      code: 'auth_dependency_cycle',
      message: `profile dependencies form a cycle: ${[...path.slice(path.indexOf(name)), name].join(' -> ')}`,
    };
  }

  if (options.reached.has(name)) {
    return options.reached;
  }

  const profile = profiles.get(name);

  if (profile === undefined) {
    return {
      code: 'auth_profile_unknown',
      message:
        options.from === null
          ? `profile ${name} is selected, but authProfiles has no usable profile by that name`
          : `profile ${options.from} depends on ${name}, but authProfiles has no usable profile by that name`,
    };
  }

  let next = options.reached;

  for (const dependency of profile.dependencies) {
    const after = collectReached(profiles, {
      name: dependency,
      from: name,
      path: [...path, name],
      reached: next,
    });

    if (isAuthProfileProblem(after)) {
      return after;
    }

    next = after;
  }

  return new Map([...next, [name, profile]]);
}

function isAuthProfileProblem(
  value: ReadonlyMap<string, AuthProfile> | AuthProfileProblem,
): value is AuthProfileProblem {
  return 'code' in value;
}

function findRepos(profile: AuthProfile): 'session' | 'all' | null {
  return profile.kind === 'github-app' ? profile.repos : null;
}

// GitHub profiles get no rules here because the broker's GitHub secret brings its own.
function getProfileRules(profile: AuthProfile): readonly AuthRule[] {
  if (profile.kind === 'github' || profile.kind === 'github-app') {
    return [];
  }

  return [{ host: profile.host, header: profile.header, scheme: profile.scheme }];
}

function hasSameRule(left: ProfileRule, right: ProfileRule): boolean {
  return (
    left.profile.secret === right.profile.secret &&
    left.profile.kind === right.profile.kind &&
    left.rule.header === right.rule.header &&
    left.rule.scheme === right.rule.scheme
  );
}

function buildSecrets(
  profiles: readonly AuthProfile[],
  entries: readonly ProfileRule[],
): ResolvedAuthSecret[] {
  const bySecret = new Map<
    string,
    { kind: AuthProfile['kind']; rules: AuthRule[]; repos: 'session' | 'all' | null }
  >(
    profiles.map((profile) => [
      profile.secret,
      { kind: profile.kind, rules: [], repos: findRepos(profile) },
    ]),
  );

  for (const item of entries) {
    bySecret.get(item.profile.secret)?.rules.push(item.rule);
  }

  return [...bySecret.entries()]
    .toSorted(([leftSecret], [rightSecret]) => (leftSecret < rightSecret ? -1 : 1))
    .map(([secret, entry]) => {
      const rules = entry.rules.toSorted((leftRule, rightRule) =>
        leftRule.host < rightRule.host ? -1 : 1,
      );

      return entry.repos === null
        ? { secret, kind: entry.kind, rules }
        : { secret, kind: entry.kind, rules, repos: entry.repos };
    });
}
