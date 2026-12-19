const REPO_PATTERN = /^(?<owner>[^/\s]+)\/(?<name>[^/\s]+)$/u;

// The owner and the bare name of a repo given as `owner/name`, or null for any other form.
export function parseGitHubRepo(
  repo: string,
): { readonly owner: string; readonly name: string } | null {
  const groups = REPO_PATTERN.exec(repo)?.groups;
  const owner = groups?.['owner'];
  const name = groups?.['name'];

  return owner === undefined || name === undefined ? null : { owner, name };
}
