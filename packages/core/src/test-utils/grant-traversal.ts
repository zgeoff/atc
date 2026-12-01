import { chmodSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { UnprivilegedUser } from './resolve-unprivileged-user';

// A folder that a test makes is private to its owner, so a command that runs as another user
// cannot reach a path inside it. This lets that user search each folder on the way to the path.
export function grantTraversal(path: string, user: UnprivilegedUser): void {
  if (user.uid === process.getuid?.()) {
    return;
  }

  let current = path;

  for (;;) {
    const info = statSync(current);
    const mode = info.mode;

    if (info.isDirectory() && (mode & 0o001) === 0) {
      chmodSync(current, mode | 0o001);
    }

    const parent = dirname(current);

    if (parent === current) {
      return;
    }

    current = parent;
  }
}
