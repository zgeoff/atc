import type { SpawnOptions } from '@atc/plugin-api';
import { buildClaudeOverrideArgs } from './build-claude-override-args';

export interface ClaudeLaunchPaths {
  readonly leadArgs: readonly string[];

  readonly scratch: string | null;
  readonly settings: string;
  readonly pluginDir: string;

  readonly pluginDirs: readonly string[];
}

export function buildClaudeArgs(
  configured: readonly string[],
  opts: SpawnOptions,
  paths: ClaudeLaunchPaths,
): string[] {
  // --add-dir and --plugin-dir are variadic and would take the prompt as a value, so the
  // settings flag sits after them and the prompt comes last.
  const isPicked = opts.launchSessionID !== undefined || typeof opts.resume === 'string';
  const kept = isPicked ? buildArgsWithoutConversation(configured) : configured;

  return [
    ...buildClaudeOverrideArgs(kept, opts),
    ...(opts.launchSessionID === undefined || typeof opts.resume === 'string'
      ? []
      : ['--session-id', opts.launchSessionID]),
    ...paths.leadArgs,
    ...(paths.scratch === null ? [] : ['--add-dir', paths.scratch]),
    '--settings',
    paths.settings,
    '--plugin-dir',
    paths.pluginDir,
    ...[...new Set(paths.pluginDirs)].flatMap((directory) => ['--plugin-dir', directory]),
    ...(opts.resume === true ? ['--resume'] : []),

    // Claude takes a session id beside a picker resume only as a fork into that id.
    ...(opts.resume === true && opts.launchSessionID !== undefined ? ['--fork-session'] : []),
    ...(typeof opts.resume === 'string' ? ['--resume', opts.resume] : []),
    ...(opts.prompt === '' ? [] : [opts.prompt]),
  ];
}

const CONVERSATION_SWITCHES = new Set(['--continue', '-c', '--fork-session']);
const CONVERSATION_RESUMES = new Set(['--resume', '-r']);

// A launch whose conversation atc picks must start that one, so it drops each configured flag
// that would pick another: a session id, a continue, a fork, and a resume with or without its value.
function buildArgsWithoutConversation(configured: readonly string[]): string[] {
  const kept: string[] = [];

  for (let index = 0; index < configured.length; index += 1) {
    const arg = configured[index] ?? '';

    if (arg === '--session-id') {
      index += 1;
      continue;
    }

    if (CONVERSATION_RESUMES.has(arg)) {
      const next = configured[index + 1];

      if (next !== undefined && !next.startsWith('-')) {
        index += 1;
      }

      continue;
    }

    if (
      CONVERSATION_SWITCHES.has(arg) ||
      arg.startsWith('--session-id=') ||
      arg.startsWith('--resume=')
    ) {
      continue;
    }

    kept.push(arg);
  }

  return kept;
}
