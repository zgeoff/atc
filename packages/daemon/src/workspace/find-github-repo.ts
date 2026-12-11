import { expandGitShorthand } from './expand-git-shorthand';
import { normalizeGitURL } from './normalize-git-url';

const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:\/\//iu;
const PATH_PATTERN = /^\/(?<repo>[\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u;

// The owner and name of a github.com repo, as `owner/name`; null for a URL of another host. It
// reads each URL form the workspace's git URL check accepts.
export function findGitHubRepo(url: string): string | null {
  const normalized = normalizeGitURL(expandGitShorthand(url.trim()));

  if (!normalized.ok || normalized.url.startsWith('/')) {
    return null;
  }

  // git reads `[user@]host:path` as an ssh URL
  const schemed = SCHEME_PATTERN.test(normalized.url)
    ? normalized.url
    : `ssh://${normalized.url.replace(':', '/')}`;

  let parsed: URL;

  try {
    parsed = new URL(schemed);
  } catch {
    return null;
  }

  if (parsed.hostname !== 'github.com') {
    return null;
  }

  return PATH_PATTERN.exec(parsed.pathname)?.groups?.['repo'] ?? null;
}
