import { resolveAuthProfiles } from '@atc/config';
import type { AuthProfileProblem, ResolvedAuthSecret } from '@atc/config';
import type { AgentID } from '@atc/core';
import type { AuthProfile, BrokerGrantScope, GatewayAuth } from '@atc/plugin-api';
import { buildBindingHash } from './build-binding-hash';
import { parseGitHubRepo } from './parse-github-repo';

export type BoundSecret = Omit<ResolvedAuthSecret, 'repos'> & {
  // set only for a github-app secret, whose grant covers these repos
  readonly scope?: BrokerGrantScope;
};

export interface AuthBinding {
  readonly agent: AgentID;
  readonly baseURL: string;
  readonly profiles: readonly string[];
  readonly secrets: readonly BoundSecret[];
  readonly placeholderEnv: Readonly<Record<string, string>>;
  readonly profileEnv: Readonly<Record<string, string>>;

  readonly telemetryHost: string | null;

  // The part of the host's repo that decides the grants of the selected github-app profiles: the
  // whole repo when one grants only the session's repo, the owner when they grant every repo, and
  // null when none is selected
  readonly takesHostRepo: 'repo' | 'owner' | null;
  readonly hash: string;
}

interface AuthGateway {
  readonly id: AgentID;
  readonly baseURL: string;
  readonly auth: GatewayAuth;
}

// `repo` is the host's GitHub repo as `owner/name`, or null when its workspace has none. A
// github-app profile grants nothing without one, since its scope names the repo's owner.
export function buildAuthBinding(
  gateway: AuthGateway,
  profiles: ReadonlyMap<string, AuthProfile>,
  legacyBrokerPlaceholders: readonly string[],
  repo: string | null,
): { readonly binding: AuthBinding } | { readonly problem: AuthProfileProblem } {
  const resolution = resolveAuthProfiles(profiles, gateway.auth.profiles);

  if ('problem' in resolution) {
    return resolution;
  }

  const resolved = resolution.resolved.secrets;
  const secrets = resolved.flatMap((secret) => collectBoundSecret(secret, repo));
  const profileEnv = resolution.resolved.env;
  const telemetryHost = resolution.resolved.telemetry?.host ?? null;

  return {
    binding: {
      agent: gateway.id,
      baseURL: gateway.baseURL,
      profiles: resolution.resolved.profiles,
      secrets,
      placeholderEnv: gateway.auth.placeholderEnv,
      profileEnv,
      telemetryHost,
      takesHostRepo: pickHostRepoPart(resolved),
      hash: buildBindingHash({ secrets, profileEnv, telemetryHost }, legacyBrokerPlaceholders),
    },
  };
}

function collectBoundSecret(secret: ResolvedAuthSecret, repo: string | null): BoundSecret[] {
  const bound = { secret: secret.secret, kind: secret.kind, rules: secret.rules };

  if (secret.repos === undefined) {
    return [bound];
  }

  const parsed = repo === null ? null : parseGitHubRepo(repo);

  if (parsed === null) {
    return [];
  }

  const repositories = secret.repos === 'all' ? 'all' : [parsed.name];

  return [{ ...bound, scope: { kind: 'github-app', owner: parsed.owner, repositories } }];
}

function pickHostRepoPart(secrets: readonly ResolvedAuthSecret[]): AuthBinding['takesHostRepo'] {
  if (secrets.some((secret) => secret.repos === 'session')) {
    return 'repo';
  }

  return secrets.some((secret) => secret.repos === 'all') ? 'owner' : null;
}
