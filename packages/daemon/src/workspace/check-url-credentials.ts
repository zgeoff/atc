import { redactURLCredentials } from './redact-url-credentials';
import { runGit } from './run-git';

type URLCredentialFinding =
  | { readonly ok: true; readonly expanded: string }
  | {
      readonly ok: false;
      readonly code: 'credential_in_url' | 'invalid_git_url';
      readonly message: string;
    };

export async function checkURLCredentials(url: string, cwd: string): Promise<URLCredentialFinding> {
  // git prints the URL as it would fetch it, with every rewrite applied.
  const expanded = await runGit(['ls-remote', '--get-url', url], { cwd });

  // A URL git can't expand may hide a rewrite that adds a credential, so it is refused unchecked.
  if (expanded.exitCode !== 0) {
    return {
      ok: false,
      code: 'invalid_git_url',
      message: `git could not expand the repository URL to check it for a credential: ${redactURLCredentials(expanded.stderr.trim())}`,
    };
  }

  const fetched = expanded.stdout.trim();

  if (!hasURLCredential(fetched)) {
    return { ok: true, expanded: fetched };
  }

  return {
    ok: false,
    code: 'credential_in_url',
    message: hasURLCredential(url)
      ? 'the repository URL carries a credential; pass it as a credentialRef instead'
      : 'a url.<base>.insteadOf rewrite in the host git config puts a credential into the repository URL; remove the rewrite or pass the credential as a credentialRef',
  };
}

const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:\/\//iu;

const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

function hasURLCredential(url: string): boolean {
  if (!SCHEME_PATTERN.test(url)) {
    return false;
  }

  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (HTTP_PROTOCOLS.has(parsed.protocol)) {
    return (
      parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== ''
    );
  }

  // any other scheme's user is a login name such as `git`, so only its password is a credential
  return parsed.password !== '';
}
