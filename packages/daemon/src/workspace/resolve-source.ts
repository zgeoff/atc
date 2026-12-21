import type { SpawnWorkspaceSource } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { checkURLCredentials } from './check-url-credentials';
import type { GitCredential } from './create-git-askpass';
import { expandGitShorthand } from './expand-git-shorthand';
import { normalizeGitURL } from './normalize-git-url';
import { readCredentialSecret } from './read-credential-secret';
import { requireStartFailure } from './require-start-failure';
import { resolveGitURL } from './resolve-git-url';
import { resolvePathSource } from './resolve-path-source';
import { runGit } from './run-git';

export interface PinnedSource {
  readonly cloneURL: string;
  readonly repoURL: string;

  readonly checkout: string;
  readonly sha?: string | undefined;
  readonly ref: string | null;
  readonly credential: GitCredential | undefined;
  readonly warnings: readonly string[];
}

export async function resolveSource(
  source: SpawnWorkspaceSource,
  staging: string,
  transports: readonly string[],
  credential: GitCredential | undefined,
): Promise<PinnedSource> {
  if (source.kind === 'path') {
    // The origin is checked as configured, before resolving it applies any
    // rewrite: a rewrite the checkout's own config holds expands it too.
    const origin = await requireNoOriginRewriteCredentials(source.path);

    const resolved = await resolvePathSource(source.path, {
      ...(source.allowDirty === undefined ? {} : { allowDirty: source.allowDirty }),
      ...(origin === null ? {} : { origin }),
      transports,
    });

    if (!resolved.ok) {
      throw new AtcError(resolved.code, resolved.message, { phase: 'resolving' });
    }

    await requireNoURLCredentials(resolved.url, staging);

    return {
      cloneURL: resolved.url,
      repoURL: resolved.url,
      checkout: resolved.sha,
      ref: resolved.branch,
      credential: undefined,
      warnings: resolved.warnings,
    };
  }

  if (credential !== undefined && readCredentialSecret(credential) === null) {
    throw new AtcError(
      'credential_missing',
      'the credential environment variable is unset or empty',
      { phase: 'resolving' },
    );
  }

  const resolved = await resolveGitURL(expandGitShorthand(source.url), staging, transports);

  if (!resolved.ok) {
    throw new AtcError(resolved.code, resolved.message, { phase: 'resolving' });
  }

  return {
    cloneURL: resolved.url,
    repoURL: resolved.url,
    checkout: source.ref ?? source.sha ?? '',
    sha: source.ref === undefined ? undefined : source.sha,
    ref: source.ref ?? null,
    credential,
    warnings: [],
  };
}

// Resolves the origin as git expands it when the check read the only origin URL as configured, so
// the path's resolution need not expand it again.
async function requireNoOriginRewriteCredentials(path: string): Promise<string | null> {
  const origin = await runGit(['config', '--get-all', 'remote.origin.url'], { cwd: path }).catch(
    requireStartFailure,
  );

  const urls = origin?.exitCode === 0 ? origin.stdout.trim().split('\n') : [];
  const last = urls.at(-1);
  const normalized = last === undefined ? null : normalizeGitURL(last);

  if (normalized?.ok !== true) {
    return null;
  }

  const expanded = await requireNoURLCredentials(normalized.url, path);

  return urls.length === 1 && normalized.url === last ? expanded : null;
}

async function requireNoURLCredentials(url: string, cwd: string): Promise<string> {
  const finding = await checkURLCredentials(url, cwd);

  if (!finding.ok) {
    throw new AtcError(finding.code, finding.message, { phase: 'resolving' });
  }

  return finding.expanded;
}
