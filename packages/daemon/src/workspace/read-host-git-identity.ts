import { tmpdir } from 'node:os';

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

// One git process reads both keys; each spawn of a session that takes the host identity reads it.
export async function readHostGitIdentity(): Promise<GitIdentity | null> {
  const listed = await readIdentityConfig();

  if (listed === null) {
    return null;
  }

  return pickGitIdentity(listed);
}

async function readIdentityConfig(): Promise<string | null> {
  try {
    const subprocess = Bun.spawn(
      ['git', 'config', '--global', '-z', '--get-regexp', String.raw`^user\.(name|email)$`],
      {
        cwd: tmpdir(),
        env: process.env,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
      },
    );

    const [stdout, exitCode] = await Promise.all([
      new Response(subprocess.stdout).text(),
      subprocess.exited,
    ]);

    return exitCode === 0 ? stdout : null;
  } catch {
    return null;
  }
}

// `-z` ends each entry with NUL and puts a newline between its key and value. A key set twice
// takes its last value, as `git config --get` does.
export function pickGitIdentity(listed: string): GitIdentity | null {
  const values = new Map<string, string>();

  for (const entry of listed.split('\0')) {
    const split = entry.indexOf('\n');

    // A key with no value, such as a bare `name` line, comes with no newline and clears the key.
    if (split === -1) {
      values.set(entry, '');
    } else {
      values.set(entry.slice(0, split), entry.slice(split + 1).trim());
    }
  }

  const name = values.get('user.name') ?? '';
  const email = values.get('user.email') ?? '';

  return name === '' || email === '' ? null : { name, email };
}
