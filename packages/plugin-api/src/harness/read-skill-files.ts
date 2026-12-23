import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { buildTarArchive } from '@atc/core';
import { AtcError } from '@atcx/contract/light';
import type { GuestFile } from '../agent-adapter';

// Copies each skill folder on the daemon's machine, keyed by its path in the session's folder.
// A later skill with the same folder name replaces an earlier one, so a spawn's skill wins over
// the agent's.
export function readSkillFiles(
  skills: readonly string[],
  warn: (line: string) => void = writeStderrLine,
): Record<string, GuestFile> {
  const files: Record<string, GuestFile> = {};

  // Reads one path at a time, so a caller that names a large skill again and again holds only one
  // more copy of it in memory.
  for (const skill of skills) {
    for (const copy of readSkillCopies(skill, warn)) {
      for (const key of Object.keys(files).filter((path) => path.startsWith(`${copy.prefix}/`))) {
        delete files[key];
      }

      Object.assign(files, copy.files);
    }
  }

  return files;
}

// The daemon's stderr is its log.
function writeStderrLine(line: string): void {
  console.error(line);
}

interface SkillCopy {
  readonly prefix: string;
  readonly files: Record<string, GuestFile>;
}

// The end of a path that names every skill in the folder before it. Such a path never refuses a
// launch: it gives each skill that can be copied, and one warning names what it left out and why.
const EVERY_SKILL = '/*';

function readSkillCopies(skill: string, warn: (line: string) => void): SkillCopy[] {
  if (!skill.endsWith(EVERY_SKILL)) {
    return [readSkillCopy(skill)];
  }

  const copies: SkillCopy[] = [];
  const problems: string[] = [];

  try {
    // The real path, so a link that moves during the read never mixes the skills of two folders.
    const folder = realpathSync(skill.slice(0, -1));

    const paths = readdirSync(folder)
      .filter((name) => !name.startsWith('.'))
      .toSorted()
      .map((name) => join(folder, name))
      .filter((path) => readStats(path)?.isFile() !== true);

    for (const path of paths) {
      const copy = readUsableSkill(path);

      if (typeof copy === 'string') {
        problems.push(copy);
      } else {
        copies.push(copy);
      }
    }

    if (paths.length === 0) {
      problems.push(`'${folder}' holds no skill folder`);
    }
  } catch (error) {
    problems.push(String(error));
  }

  if (problems.length > 0) {
    warn(`atc skills '${skill}' left out: ${problems.join('; ')}`);
  }

  return copies;
}

// The folder, inside a session's own folder, that holds a copy of each of the session's skills
// under skills/: a Claude plugin folder, and the folder a Codex or Grok session home links.
export const SESSION_SKILLS_FOLDER = 'atc-skills';

function readSkillCopy(skill: string): SkillCopy {
  const problem = readMissingSkillProblem(skill);

  if (problem !== null) {
    throw new AtcError('bad_args', problem);
  }

  const prefix = `${SESSION_SKILLS_FOLDER}/skills/${basename(skill)}`;
  const root = realpathSync(skill);

  return { prefix, files: readTreeFiles({ skill, root }, root, prefix, new Set()) };
}

export function readSkillFolderProblem(skill: string): string | null {
  return skill.endsWith(EVERY_SKILL) ? null : readMissingSkillProblem(skill);
}

function readMissingSkillProblem(skill: string): string | null {
  return readStats(join(skill, 'SKILL.md'))?.isFile() === true
    ? null
    : `skill folder '${skill}' holds no SKILL.md`;
}

function readStats(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

// The skill's folder as named, and the real path every file it holds must resolve inside: a
// remote session gets a copy, so a link out of the folder would send another file there.
interface SkillRoot {
  readonly skill: string;
  readonly root: string;
}

function readTreeFiles(
  skillRoot: SkillRoot,
  directory: string,
  prefix: string,
  seen: ReadonlySet<string>,
): Record<string, GuestFile> {
  const stats = readStats(directory);
  const key = stats === null ? null : `${stats.dev}:${stats.ino}`;

  if (key === null || seen.has(key)) {
    return {};
  }

  const below = new Set([...seen, key]);

  const files: Record<string, GuestFile> = {};

  for (const name of readdirSync(directory).toSorted()) {
    const path = readRealPath(join(directory, name));

    if (path === null) {
      continue;
    }

    if (!isInsideRoot(path, skillRoot.root)) {
      throw new AtcError(
        'bad_args',
        `skill folder '${skillRoot.skill}' links ${name} to a path outside the skill folder`,
      );
    }

    const entry = readStats(path);

    if (entry?.isFile() === true) {
      const content = readFileSync(path);

      files[`${prefix}/${name}`] = (entry.mode & 0o100) === 0 ? content : { content, mode: 0o755 };
    } else if (entry?.isDirectory() === true) {
      Object.assign(files, readTreeFiles(skillRoot, path, `${prefix}/${name}`, below));
    }
  }

  return files;
}

// A dangling link has no real path, and the copy skips it as it skips any missing file.
function readRealPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function isInsideRoot(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`);
}

// The skill's copy, or why it has none.
function readUsableSkill(skill: string): SkillCopy | string {
  try {
    const copy = readSkillCopy(skill);

    // A guest takes its files as an archive, and one path too long for that would refuse them all.
    buildTarArchive(Object.keys(copy.files).map((path) => ({ path, content: '' })));

    return copy;
  } catch (error) {
    return `'${skill}' (${error instanceof Error ? error.message : String(error)})`;
  }
}
