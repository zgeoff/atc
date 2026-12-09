import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const GLOB_CHARACTERS = /[*?[{]/u;

export function readRootDirs(roots: readonly string[]): string[] {
  return roots.flatMap((root) =>
    GLOB_CHARACTERS.test(root) ? readGlobDirs(root) : readChildDirs(root),
  );
}

function readGlobDirs(pattern: string): string[] {
  const segments = pattern.split('/');
  const firstGlobIndex = segments.findIndex((segment) => GLOB_CHARACTERS.test(segment));
  const base = segments.slice(0, firstGlobIndex).join('/') || (pattern.startsWith('/') ? '/' : '.');
  const rest = segments.slice(firstGlobIndex).join('/');

  try {
    return [...new Bun.Glob(rest).scanSync({ cwd: base, onlyFiles: false, absolute: true })]
      .filter((path) => probeDirectory(path))
      .toSorted();
  } catch {
    return [];
  }
}

function probeDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readChildDirs(directory: string): string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => join(directory, entry.name))
      .toSorted();
  } catch {
    return [];
  }
}
