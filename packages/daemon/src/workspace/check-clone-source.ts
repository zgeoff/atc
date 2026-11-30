import type { CloneSource, CloneSourceRequest } from '@atc/plugin-api';
import { COMMIT_ID_PATTERN } from '@atcx/contract';

type CloneSourceCheck =
  | { readonly ok: true; readonly source: CloneSource; readonly scheme: string }
  | { readonly ok: false; readonly reason: string };

const SOURCE_SCHEMES = new Set(['git:', 'http:', 'https:']);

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

  const url = URL.parse(answer.url);

  if (url === null || !SOURCE_SCHEMES.has(url.protocol)) {
    return { ok: false, reason: 'its URL is not a git, http or https URL' };
  }

  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return { ok: false, reason: 'its URL holds a user name, password, query or fragment' };
  }

  return {
    ok: true,
    source: { ok: true, url: answer.url, sha: answer.sha, branch: answer.branch },
    scheme: url.protocol.slice(0, -1),
  };
}

// A branch name by git's own rules, as `git check-ref-format --branch` applies them.
const INVALID_BRANCH_PATTERNS = [
  /^-/u,
  /^@$/u,
  /^\/|\/$|\/\/|\.\.|@\{|\.$/u,
  /[\s~^:?*[\\]/u,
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
