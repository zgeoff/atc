import { expandGitShorthand } from './expand-git-shorthand';

const SCP_PATTERN = /^[\w.-]+@github\.com:[\w.-]+\/(?<name>[\w.-]+?)(?:\.git)?\/?$/u;
const PATH_PATTERN = /^\/[\w.-]+\/(?<name>[\w.-]+?)(?:\.git)?\/?$/u;

// The bare name of a github.com repo, as a grant's scope names it; null for a URL of another host.
export function findGitHubRepoName(url: string): string | null {
  const expanded = expandGitShorthand(url.trim());
  const scp = SCP_PATTERN.exec(expanded)?.groups?.['name'];

  if (scp !== undefined) {
    return scp;
  }

  let parsed: URL;

  try {
    parsed = new URL(expanded);
  } catch {
    return null;
  }

  if (parsed.hostname !== 'github.com') {
    return null;
  }

  return PATH_PATTERN.exec(parsed.pathname)?.groups?.['name'] ?? null;
}
