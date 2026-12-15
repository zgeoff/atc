import { resolveAuthProfiles } from '@atc/config';
import type { AuthProfileProblem, ResolvedAuthSecret } from '@atc/config';
import type { AgentID } from '@atc/core';
import type { AuthProfile, BrokerGrantScope, GatewayAuth } from '@atc/plugin-api';
import { buildBindingHash } from './build-binding-hash';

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

  // true when a selected profile grants only the session's own repo, so the host's repo decides
  // the grant
  readonly takesSessionRepo: boolean;
  readonly hash: string;
}

interface AuthGateway {
  readonly id: AgentID;
  readonly baseURL: string;
  readonly auth: GatewayAuth;
}

// `repo` is the host's GitHub repo as `owner/name`, or null when its workspace has none. A profile
// scoped to the session's repo grants nothing without one, and names the repo without its owner,
// which the installation fixes.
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
      takesSessionRepo: resolved.some((secret) => secret.repos === 'session'),
      hash: buildBindingHash({ secrets, profileEnv, telemetryHost }, legacyBrokerPlaceholders),
    },
  };
}

function collectBoundSecret(secret: ResolvedAuthSecret, repo: string | null): BoundSecret[] {
  const bound = { secret: secret.secret, kind: secret.kind, rules: secret.rules };

  if (secret.repos === undefined) {
    return [bound];
  }

  if (secret.repos === 'all') {
    return [{ ...bound, scope: { kind: 'github-app', repositories: 'all' } }];
  }

  if (repo === null) {
    return [];
  }

  const name = repo.slice(repo.indexOf('/') + 1);

  return [{ ...bound, scope: { kind: 'github-app', repositories: [name] } }];
}
