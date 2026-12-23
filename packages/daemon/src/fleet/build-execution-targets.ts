import type { TargetConfig, TargetConfigError } from '@atc/config';
import type { TargetIdentityRule } from '@atc/core';
import type { ExecutionProvider, PlaceParts } from '@atc/plugin-api';
import { buildTargetIdentity } from '@atc/store';

export interface ExecutionTarget {
  readonly id: string;
  readonly kind: string;
  readonly options: Readonly<Record<string, unknown>>;

  readonly identity: string;

  readonly identityRule?: TargetIdentityRule;

  // what a client shows for the target's place; absent when the config sets no label
  readonly label?: string;

  // the folders whose skills a client's spawn may name when the target is remote
  readonly skillsRoots?: readonly string[];

  // absent for a provider with no place rule, which has daemon scope
  readonly placeParts?: PlaceParts;

  readonly provider: ExecutionProvider | null;
}

export interface ProviderBuild {
  readonly provider: ExecutionProvider | null;
  readonly problem: string | null;

  // The plugin defines this rule, so it is known even when the provider fails to build.
  readonly identityRule?: TargetIdentityRule | undefined;

  readonly placeParts?: PlaceParts | undefined;
}

interface ExecutionTargetsBuild {
  readonly targets: ExecutionTarget[];
  readonly errors: TargetConfigError[];
}

export function buildExecutionTargets(
  configs: readonly TargetConfig[],
  buildProvider: (config: TargetConfig) => ProviderBuild,
): ExecutionTargetsBuild {
  const errors: TargetConfigError[] = [];

  const targets = configs.map((config) => {
    const built = buildProvider(config);

    if (built.problem !== null) {
      errors.push({ scope: 'target', target: config.id, problem: built.problem });
    }

    return {
      id: config.id,
      kind: config.provider,
      options: config.options,
      identity: buildTargetIdentity(config.provider, config.options, built.identityRule),
      ...(built.identityRule === undefined ? {} : { identityRule: built.identityRule }),
      ...(config.label === undefined ? {} : { label: config.label }),
      ...(config.skillsRoots === undefined ? {} : { skillsRoots: config.skillsRoots }),
      ...(built.placeParts === undefined ? {} : { placeParts: built.placeParts }),
      provider: built.provider,
    };
  });

  return { targets, errors };
}
