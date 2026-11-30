import type { CloneSource, CloneSourceRequest } from '@atc/plugin-api';
import { COMMIT_ID_PATTERN } from '@atcx/contract';

type CloneSourceCheck =
  | { readonly ok: true; readonly source: CloneSource; readonly scheme: string }
  | { readonly ok: false; readonly reason: string };

export function checkCloneSource(
  request: CloneSourceRequest,
  answer: CloneSource,
): CloneSourceCheck {
  const refIsCommit = COMMIT_ID_PATTERN.test(request.ref);

  if (!COMMIT_ID_PATTERN.test(answer.sha)) {
    return { ok: false, reason: 'its commit is not a full commit ID' };
  }

  if (refIsCommit && answer.sha !== request.ref) {
    return { ok: false, reason: 'its commit differs from the commit ID the ref names' };
  }

  if (!refIsCommit && request.sha !== undefined && answer.sha !== request.sha) {
    return { ok: false, reason: 'its commit differs from the pinned commit' };
  }

  const branchReason = findBranchProblem(answer.branch, refIsCommit);

  if (branchReason !== null) {
    return { ok: false, reason: branchReason };
  }

  const scheme = findSourceScheme(answer.url);

  if (scheme === null) {
    return { ok: false, reason: 'its URL is not a plain git, http or https URL' };
  }

  return {
    ok: true,
    source: { ok: true, url: answer.url, sha: answer.sha, branch: answer.branch },
    scheme,
  };
}

// A branch name by git's own rules, as `git check-ref-format --branch` applies them, except that
// `refs/` and `HEAD` are never a branch here.
const INVALID_BRANCH_PATTERNS = [
  /^-/u,
  /^HEAD$/u,
  /^\/|\/$|\/\/|\.\.|@\{|\.$/u,
  /[ ~^:?*[\\]/u,
  /(?:^|\/)\./u,
  /\.lock(?:\/|$)/u,
];

function findBranchProblem(branch: string | null, refIsCommit: boolean): string | null {
  if (branch === null) {
    return null;
  }

  if (refIsCommit) {
    return 'it names a branch for a ref that is a commit ID';
  }

  if (
    typeof branch !== 'string' ||
    branch === '' ||
    [...branch].some((character) => isControlCharacter(character)) ||
    branch.startsWith('refs/') ||
    INVALID_BRANCH_PATTERNS.some((pattern) => pattern.test(branch))
  ) {
    return 'its branch is not a valid branch name';
  }

  return null;
}

function isControlCharacter(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;

  return code < 0x20 || code === 0x7f;
}

// Git and the URL parser read a backslash, a lone scheme colon and the end of the authority
// differently, so the URL must be plain: a host, a path, and nothing git could read as a credential.
const SOURCE_URL_PATTERN = /^(?<scheme>git|https?):\/\/[^\s\\/?#@]+(?:\/[^\s\\?#]*)?$/u;

function findSourceScheme(url: string): string | null {
  const match = SOURCE_URL_PATTERN.exec(url);

  if (match === null || [...url].some((character) => isControlCharacter(character))) {
    return null;
  }

  return URL.canParse(url) ? (match.groups?.['scheme'] ?? null) : null;
}
