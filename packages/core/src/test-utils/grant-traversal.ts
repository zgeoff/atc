import { chmodSync, realpathSync, statSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { readBlockingFolder } from './read-blocking-folder';
import type { UnprivilegedUser } from './resolve-unprivileged-user';

// Lets another user search each folder from the path up to `tempRoot`, the folder the test or its
// harness created under the OS temp folder, and returns a function that puts each mode back.
// Nothing above `tempRoot` changes: a closed folder there makes it throw.
export function grantTraversal(path: string, user: UnprivilegedUser, tempRoot: string): () => void {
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

  const root = realpathSync(tempRoot);
  const start = realpathSync(path);
  const fromRoot = relative(root, start);

  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) {
    throw new Error(
      `${start} is outside the test temp root ${root}, so the helper will not open it`,
    );
  }

  const blocking = readBlockingFolder(dirname(root));

  if (blocking !== null) {
    throw new Error(
      `${blocking} is closed to other users, so user ${user.uid} cannot reach ${root}: the test temp root must sit under a folder every user can search`,
    );
  }

  let current = start;

  try {
    for (;;) {
      const info = statSync(current);
      const mode = info.mode & 0o7777;

      if (info.isDirectory() && (mode & 0o001) === 0) {
        chmodSync(current, mode | 0o001);

        changed.push({ path: current, mode });
      }

      if (current === root) {
        return restore;
      }

      current = dirname(current);
    }
  } catch (error) {
    // A failure part way up leaves no caller holding the restore, so put back what changed here.
    restore();
    throw error;
  }
}
