import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

const GLOB_CHARACTERS = /[*?[{]/u;

export async function readRootDirs(roots: readonly string[]): Promise<string[]> {
  const perRoot = await Promise.all(
    roots.map((root) => (GLOB_CHARACTERS.test(root) ? readGlobDirs(root) : readChildDirs(root))),
  );

  return perRoot.flat();
}

async function readGlobDirs(pattern: string): Promise<string[]> {
  const start = pattern.startsWith('/') ? '/' : '.';

  const perAlternative = await Promise.all(
    expandBraces(pattern).map((alternative) =>
      readSegmentMatches(
        start,
        alternative.split('/').filter((segment) => segment !== ''),
      ),
    ),
  );

  return [...new Set(perAlternative.flat())].toSorted();
}

function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf('{');

  if (open === -1) {
    return [pattern];
  }

  const options: string[] = [];
  let depth = 0;
  let optionStart = open + 1;

  for (let index = open; index < pattern.length; index += 1) {
    const character = pattern[index];

    if (character === '{') {
      depth += 1;
    } else if (character === ',' && depth === 1) {
      options.push(pattern.slice(optionStart, index));

      optionStart = index + 1;
    } else if (character === '}') {
      depth -= 1;

      if (depth === 0) {
        options.push(pattern.slice(optionStart, index));

        return options.flatMap((option) =>
          expandBraces(`${pattern.slice(0, open)}${option}${pattern.slice(index + 1)}`),
        );
      }
    }
  }

  return [pattern];
}

// Bun.Glob's scan fails on a brace group that holds a slash, and one unreadable directory aborts
// the whole scan, so the walk below does its own matching, one segment at a time.
async function readSegmentMatches(
  directory: string,
  segments: readonly string[],
): Promise<string[]> {
  const [segment, ...rest] = segments;

  if (segment === undefined) {
    const isDirectory = await probeDirectory(directory);

    return isDirectory ? [directory] : [];
  }

  if (segment === '**') {
    return readGlobstarMatches(directory, rest);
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

async function readGlobstarMatches(directory: string, rest: readonly string[]): Promise<string[]> {
  const here = rest.length === 0 ? [] : await readSegmentMatches(directory, rest);

  const subdirectories = await readSubdirectoryNames(directory, false);

  const names = subdirectories.filter((name) => !name.startsWith('.'));
  const own = rest.length === 0 ? names.map((name) => join(directory, name)) : [];

  const below = await Promise.all(
    names.map((name) => readGlobstarMatches(join(directory, name), rest)),
  );

  return [...here, ...own, ...below.flat()];
}

async function readSubdirectoryNames(directory: string, followLinks: boolean): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });

    const isDirectory = await Promise.all(
      entries.map((entry) =>
        followLinks && entry.isSymbolicLink()
          ? probeDirectory(join(directory, entry.name))
          : entry.isDirectory(),
      ),
    );

    return entries.filter((_entry, index) => isDirectory[index]).map((entry) => entry.name);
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
