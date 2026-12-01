import { chmodSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { UnprivilegedUser } from './resolve-unprivileged-user';

// A folder that a test makes is private to its owner, so a command that runs as another user
// cannot reach a path inside it. This lets that user search each folder on the way to the path,
// and returns a function that puts each folder's mode back.
export function grantTraversal(path: string, user: UnprivilegedUser): () => void {
  const changed: { path: string; mode: number }[] = [];

  const restore = () => {
    for (const entry of changed.toReversed()) {
      try {
        chmodSync(entry.path, entry.mode);
      } catch {}
    }
  };

  if (user.uid === process.getuid?.()) {
    return restore;
  }

  let current = path;

  try {
    for (;;) {
      const info = statSync(current);
      const mode = info.mode & 0o7777;

      if (info.isDirectory() && (mode & 0o001) === 0) {
        chmodSync(current, mode | 0o001);

        changed.push({ path: current, mode });
      }

      const parent = dirname(current);

      if (parent === current) {
        return restore;
      }

      current = parent;
    }
  } catch (error) {
    // A failure part way up leaves no caller holding the restore, so put back what changed here.
    restore();
    throw error;
  }
}
