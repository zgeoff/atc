import { match } from 'ts-pattern';
import type { AuthBinding } from './build-auth-binding';
import { parseGitHubRepo } from './parse-github-repo';

export function isSameHostRepo(
  takesHostRepo: AuthBinding['takesHostRepo'],
  hostRepo: string | null,
  repo: string | null,
): boolean {
  return match(takesHostRepo)
    .with('repo', () => hostRepo === repo)
    .with('owner', () => findRepoOwner(hostRepo) === findRepoOwner(repo))
    .with(null, () => true)
    .exhaustive();
}

function findRepoOwner(repo: string | null): string | null {
  return repo === null ? null : (parseGitHubRepo(repo)?.owner ?? null);
}
