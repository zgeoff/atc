import type { SpawnWorkspaceSource } from '@atcx/contract';
import { findGitHubRepoName } from './find-github-repo-name';
import { runGit } from './run-git';

// A path source names the repo its origin remote names. A path the materialization would refuse
// names none here, and the materialization reports why.
export async function readSourceRepoName(source: SpawnWorkspaceSource): Promise<string | null> {
  if (source.kind === 'git') {
    return findGitHubRepoName(source.url);
  }

  const origin = await runGit(['ls-remote', '--get-url', 'origin'], { cwd: source.path }).catch(
    () => null,
  );

  return origin === null || origin.exitCode !== 0 ? null : findGitHubRepoName(origin.stdout);
}
