import { realpathSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

// Returns the first folder on the way from the path up to `/` that other users cannot search, or
// the path itself when it is a file that other users cannot read. Returns null when every user can
// reach the path. It follows symlinks, so it checks the folders of the link and of its target.
export function readBlockingFolder(path: string): string | null {
  const real = realpathSync(path);

  return readBlockingOnChain(path) ?? (real === path ? null : readBlockingOnChain(real));
}

function readBlockingOnChain(start: string): string | null {
  let current = start;

  for (;;) {
    const info = statSync(current);
    const needed = current === start && !info.isDirectory() ? 0o004 : 0o001;

    if ((info.mode & needed) === 0) {
      return current;
    }

    const parent = dirname(current);

    if (parent === current) {
      return null;
    }

    current = parent;
  }
}
