import { join } from 'node:path';
import { stateDir } from '@atc/config';
import { writeLocalSkillFiles } from '@atc/plugin-api';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';

// Copies a terminal session's skills into a plugin folder in the session's own folder on the
// daemon's machine, and returns the plugin folders the launch passes; none for a session with no
// skills.
export function writeLocalSkillPlugin(
  session: SessionID | undefined,
  skills: readonly string[],
  directory: string = stateDir,
): string[] {
  if (skills.length === 0) {
    return [];
  }

  if (session === undefined) {
    throw new AtcError('internal', 'a launch with skills needs the session it runs');
  }

  return [writeLocalSkillFiles(join(directory, 'sessions', session), skills)];
}
