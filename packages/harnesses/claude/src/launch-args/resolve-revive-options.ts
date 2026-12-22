import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveAgentHome } from '@atc/config/host';
import type { SpawnOptions } from '@atc/plugin-api';

// Claude writes no transcript before a session's first prompt. It then refuses to resume the
// session, and starts it again only under its id. It refuses that id once a transcript exists.
export function resolveReviveOptions(
  opts: SpawnOptions,
  env: Readonly<Record<string, string>> | undefined,
  homeDir: string | undefined,
): SpawnOptions {
  const id = opts.launchSessionID;

  if (id === undefined || opts.resume !== id) {
    return opts;
  }

  // The launch env can move Claude's config folder after Claude starts, so either may hold it.
  const homes = [resolveAgentHome('CLAUDE_CONFIG_DIR', '.claude', homeDir)];
  const configured = env?.['CLAUDE_CONFIG_DIR'];

  if (configured !== undefined && configured !== '') {
    homes.push(resolve(configured));
  }

  return homes.some((home) => probeTranscript(home, id)) ? opts : { ...opts, resume: false };
}

function probeTranscript(home: string, id: string): boolean {
  const projects = join(home, 'projects');

  return (
    existsSync(projects) &&
    readdirSync(projects).some((project) => existsSync(join(projects, project, `${id}.jsonl`)))
  );
}
