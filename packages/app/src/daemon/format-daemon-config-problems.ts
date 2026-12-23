import type { Config, TargetConfigError } from '@atc/config';
import { formatConfigMigration } from '../config/format-config-migration';

export function formatDaemonConfigProblems(
  config: Config,
  targetErrors: readonly TargetConfigError[],
  sourceProblems: readonly string[],
): string[] {
  const lines = targetErrors.map((error) =>
    error.scope === 'config'
      ? `${error.path} cannot be used (${error.problem}: ${error.detail}); every spawn is refused, local ones included, until it is fixed`
      : error.problem,
  );

  lines.push(
    ...config.principalErrors,
    ...config.workspaceErrors,
    ...config.authProfileErrors,
    ...config.agentErrors,
    ...config.sourceErrors,
    ...config.keymapErrors,
    ...(config.migration === null ? [] : formatConfigMigration(config.migration)),
    ...sourceProblems,
  );

  return lines.map((line) => `atc daemon: config: ${line}`);
}
