import type { ExecutionProvider } from '@atc/plugin-api';
import type { Landing } from './materialize-deps';
import { REPOSITORY_ENV_UNSET_ARGV } from './repository-env-unset-argv';

export const EMPTY_DIR_SCRIPT = 'find "$1" -mindepth 1 -delete';

type EmptiedDirectory = { readonly ok: true } | { readonly ok: false; readonly reason: string };

// A failed clone from a source can leave files behind, and a fallback clone needs an empty folder.
export async function emptyGuestDirectory(
  provider: Pick<ExecutionProvider, 'runCommand'>,
  landing: Landing,
): Promise<EmptiedDirectory> {
  const run = await provider.runCommand({
    argv: [...REPOSITORY_ENV_UNSET_ARGV, 'sh', '-c', EMPTY_DIR_SCRIPT, 'sh', landing.directory],
    cwd: '/',
    host: landing.host,
  });

  return run.exitCode === 0 ? { ok: true } : { ok: false, reason: run.stderr.trim() };
}
