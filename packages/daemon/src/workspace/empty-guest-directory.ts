import type { ExecutionProvider } from '@atc/plugin-api';
import type { Landing } from './materialize-deps';
import { REPOSITORY_ENV_UNSET_ARGV } from './repository-env-unset-argv';

// A failed clone from a source can leave files behind, and a fallback clone needs an empty folder.
export async function emptyGuestDirectory(
  provider: Pick<ExecutionProvider, 'runCommand'>,
  landing: Landing,
): Promise<void> {
  await provider.runCommand({
    argv: [
      ...REPOSITORY_ENV_UNSET_ARGV,
      'sh',
      '-c',
      'find "$1" -mindepth 1 -delete',
      'sh',
      landing.directory,
    ],
    cwd: '/',
    host: landing.host,
  });
}
