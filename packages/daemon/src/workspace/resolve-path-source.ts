import { statSync } from 'node:fs';
import { normalizeGitURL } from './normalize-git-url';
import { runGit } from './run-git';

interface PathSourceOptions {
  readonly allowDirty?: 'refuse' | 'warn';

  // The origin URL as git expands it, when the caller has read it already.
  readonly origin?: string;

  readonly transports: readonly string[];
}

interface ResolvedPathSource {
  readonly ok: true;
  readonly url: string;
  readonly sha: string;
  readonly branch: string | null;
  readonly dirty: boolean;
  readonly warnings: readonly string[];
}

type PathSourceRefusalCode =
  | 'not_a_git_repo'
  | 'no_commits'
  | 'unreadable_tree'
  | 'has_submodules'
  | 'workspace_dirty'
  | 'no_origin'
  | 'invalid_git_url'
  | 'unpushed_head';

interface PathSourceRefusal {
  readonly ok: false;
  readonly code: PathSourceRefusalCode;
  readonly message: string;
}

export async function resolvePathSource(
  path: string,
  options: PathSourceOptions,
): Promise<PathSourceRefusal | ResolvedPathSource> {
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { ok: false, code: 'not_a_git_repo', message: `${path} is not a directory` };
  }

  // Outside a work tree git exits 128 and prints no top level; with no commit it exits 1 after
  // printing the top level.
  const head = await runGit(
    ['rev-parse', '--show-toplevel', '--verify', '--quiet', 'HEAD^{commit}'],
    {
      cwd: path,
    },
  );

  const [root = '', sha = ''] = head.stdout.trim().split('\n');

  if (root === '' || (head.exitCode !== 0 && head.exitCode !== 1)) {
    return { ok: false, code: 'not_a_git_repo', message: `${path} is not inside a git work tree` };
  }

  if (head.exitCode !== 0 || sha === '') {
    return { ok: false, code: 'no_commits', message: `${root} has no commit to check out` };
  }

  const tree = await runGit(['ls-tree', '-r', '--full-tree', sha], { cwd: root });

  if (tree.exitCode !== 0) {
    return {
      ok: false,
      code: 'unreadable_tree',
      message: `cannot list the tree of ${sha} in ${root}: ${tree.stderr.trim()}`,
    };
  }

  if (hasSubmodules(tree.stdout)) {
    return { ok: false, code: 'has_submodules', message: `${root} uses submodules` };
  }

  const status = await runGit(['status', '--porcelain', '--untracked-files=all'], { cwd: root });

  if (status.exitCode !== 0) {
    return {
      ok: false,
      code: 'unreadable_tree',
      message: `cannot read the status of ${root}: ${status.stderr.trim()}`,
    };
  }

  const changed = countChangedPaths(status.stdout);
  const dirty = changed > 0;
  const warnings: string[] = [];

  if (dirty && options.allowDirty === 'refuse') {
    return {
      ok: false,
      code: 'workspace_dirty',
      message: `${root} has uncommitted or untracked changes`,
    };
  }

  if (dirty) {
    // Some displays truncate the warning, so the commit goes first to stay visible.
    warnings.push(
      `cloned commit ${sha.slice(0, 12)}; left ${changed} uncommitted or untracked ${changed === 1 ? 'path' : 'paths'} behind in ${root}`,
    );
  }

  const readOrigin = options.origin === undefined ? readOriginURL(root) : options.origin;

  const originURL = await readOrigin;

  if (originURL === null) {
    return { ok: false, code: 'no_origin', message: `${root} has no origin remote` };
  }

  const url = normalizeGitURL(originURL);

  if (!url.ok) {
    return { ok: false, code: url.code, message: `origin of ${root}: ${url.message}` };
  }

  const pushed = await probeOnOrigin(root, sha, options.transports);

  if (!pushed) {
    return { ok: false, code: 'unpushed_head', message: `${sha} is not on origin; push it first` };
  }

  const branch = await runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root });

  return {
    ok: true,
    url: url.url,
    sha,
    branch: branch.exitCode === 0 ? branch.stdout.trim() : null,
    dirty,
    warnings,
  };
}

// A workspace clone never initializes submodules, so a repo that uses them would ship an
// incomplete tree.
function hasSubmodules(listing: string): boolean {
  return listing
    .split('\n')
    .some((line) => line.startsWith('160000 ') || line.endsWith('\t.gitmodules'));
}

function countChangedPaths(porcelain: string): number {
  return porcelain.split('\n').filter((line) => line.trim() !== '').length;
}

async function readOriginURL(root: string): Promise<string | null> {
  const origin = await runGit(['ls-remote', '--get-url', 'origin'], { cwd: root });

  const url = origin.stdout.trim();

  // With no origin configured, git echoes the remote name back.
  return origin.exitCode !== 0 || url === '' || url === 'origin' ? null : url;
}

async function probeOnOrigin(
  root: string,
  sha: string,
  transports: readonly string[],
): Promise<boolean> {
  const tracking = await runGit(['branch', '-r', '--contains', sha, '--list', 'origin/*'], {
    cwd: root,
  });

  if (tracking.exitCode === 0 && tracking.stdout.trim() !== '') {
    return true;
  }

  const advertised = await runGit(['ls-remote', 'origin'], { cwd: root, transports });

  return (
    advertised.exitCode === 0 &&
    advertised.stdout.split('\n').some((line) => line.split('\t')[0] === sha)
  );
}
