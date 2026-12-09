import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const GLOB_CHARACTERS = /[*?[{]/u;

export async function readRootDirs(roots: readonly string[]): Promise<string[]> {
  const perRoot = await Promise.all(
    roots.map((root) => (GLOB_CHARACTERS.test(root) ? readGlobDirs(root) : readChildDirs(root))),
  );

  return perRoot.flat();
}

// Config refuses `**` and a brace group that holds a slash, so each segment of a pattern matches
// one level. The walk matches each level itself, because Bun.Glob's scan aborts on one unreadable
// directory.
async function readGlobDirs(pattern: string): Promise<string[]> {
  const start = pattern.startsWith('/') ? '/' : '.';
  const segments = pattern.split('/').filter((segment) => segment !== '');

  const matches = await readSegmentMatches(start, segments);

  return matches.toSorted();
}

async function readSegmentMatches(
  directory: string,
  segments: readonly string[],
): Promise<string[]> {
  const [segment, ...rest] = segments;

  if (segment === undefined) {
    const isDirectory = await probeDirectory(directory);

    return isDirectory ? [directory] : [];
  }

  if (!GLOB_CHARACTERS.test(segment)) {
    return readSegmentMatches(join(directory, segment), rest);
  }

  const glob = new Bun.Glob(segment);

  const names = await readSubdirectoryNames(directory, true);

  const perName = await Promise.all(
    names
      .filter((name) => (segment.startsWith('.') || !name.startsWith('.')) && glob.match(name))
      .map((name) => readSegmentMatches(join(directory, name), rest)),
  );

  return perName.flat();
}

async function probeDirectory(path: string): Promise<boolean> {
  try {
    const info = await stat(path);

    return info.isDirectory();
  } catch {
    return false;
  }
}

async function readSubdirectoryNames(directory: string, followLinks: boolean): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });

    const names = await Promise.all(
      entries.map(async (entry) => {
        const isDirectory =
          followLinks && entry.isSymbolicLink()
            ? await probeDirectory(join(directory, entry.name))
            : entry.isDirectory();

        return isDirectory ? [entry.name] : [];
      }),
    );

    return names.flat();
  } catch {
    return [];
  }
}

async function readChildDirs(directory: string): Promise<string[]> {
  const names = await readSubdirectoryNames(directory, false);

  return names
    .filter((name) => !name.startsWith('.'))
    .map((name) => join(directory, name))
    .toSorted();
}
