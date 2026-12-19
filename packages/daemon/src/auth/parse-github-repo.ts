// The login rule the credential broker checks a grant's owner against, so atc skips a grant
// the broker would refuse
const REPO_PATTERN =
  /^(?<owner>[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]+)?)\/(?<name>[A-Za-z0-9._-]+)$/u;

const MAX_OWNER_LENGTH = 39;
const MAX_NAME_LENGTH = 100;

// GitHub reads a login in any case, so the owner is lower-cased: two remotes of one account then
// share a guest and a binding.
export function parseGitHubRepo(
  repo: string,
): { readonly owner: string; readonly name: string } | null {
  const groups = REPO_PATTERN.exec(repo)?.groups;
  const owner = groups?.['owner'];
  const name = groups?.['name'];

  if (
    owner === undefined ||
    name === undefined ||
    owner.length > MAX_OWNER_LENGTH ||
    name.length > MAX_NAME_LENGTH
  ) {
    return null;
  }

  return { owner: owner.toLowerCase(), name };
}
