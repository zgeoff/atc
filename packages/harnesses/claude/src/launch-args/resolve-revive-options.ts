import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { resolveAgentHome } from '@atc/config/host';
import type { SpawnOptions } from '@atc/plugin-api';

// Claude writes no transcript before a session's first prompt. It then refuses to resume the
// session, and starts it again only under its id. It refuses that id once a transcript exists.
export function resolveReviveOptions(
  opts: SpawnOptions,
  configDir: string | null | undefined,
  homeDir: string | undefined,
): SpawnOptions {
  const id = opts.launchSessionID;

  if (id === undefined || opts.resume !== id) {
    return opts;
  }

  // The launch env can move Claude's config folder after Claude starts, so either may hold it.
  const inherited = resolveAgentHome('CLAUDE_CONFIG_DIR', '.claude', homeDir);
  const homes = [inherited, configDir ?? ''].filter((home) => home !== '');

  return homes.every((home) => probeTranscriptMissing(home, id))
    ? { ...opts, resume: false }
    : opts;
}

// A folder that can't be read may still hold the transcript. Claude reads a relative one from the
// session's own directory, so it can't be read from here.
function probeTranscriptMissing(home: string, id: string): boolean {
  if (!isAbsolute(home)) {
    return false;
  }

  const projects = join(home, 'projects');

  try {
    return !readdirSync(projects).some((project) =>
      existsSync(join(projects, project, `${id}.jsonl`)),
    );
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
  }
}
