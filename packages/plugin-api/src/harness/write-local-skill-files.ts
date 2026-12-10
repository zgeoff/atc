import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SESSION_SKILLS_FOLDER, readSkillFiles } from './read-skill-files';

// Writes a fresh copy of each skill into the session's folder on the daemon's machine, for a
// terminal launch there, and returns the folder that holds them.
export function writeLocalSkillFiles(directory: string, skills: readonly string[]): string {
  const files = readSkillFiles(skills);
  const root = join(directory, SESSION_SKILLS_FOLDER);

  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true, mode: 0o700 });

  for (const [path, file] of Object.entries(files)) {
    const target = join(directory, path);
    const content = typeof file === 'string' || file instanceof Uint8Array ? file : file.content;

    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, content, { mode: 0o600 });

    if (typeof file === 'object' && !(file instanceof Uint8Array)) {
      chmodSync(target, file.mode);
    }
  }

  return root;
}
