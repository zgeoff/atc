import type { SpawnWorkspaceSource } from '@atcx/contract';
import { findGitHubRepo } from './find-github-repo';
import { runGit } from './run-git';

// A path source names the repo its origin remote names. A path the materialization would refuse
// names none here, and the materialization reports why.
export async function readSourceRepo(source: SpawnWorkspaceSource): Promise<string | null> {
  if (source.kind === 'git') {
    return findGitHubRepo(source.url);
  }

  const origin = await runGit(['ls-remote', '--get-url', 'origin'], { cwd: source.path }).catch(
    () => null,
  );

  return origin === null || origin.exitCode !== 0 ? null : findGitHubRepo(origin.stdout);
}
