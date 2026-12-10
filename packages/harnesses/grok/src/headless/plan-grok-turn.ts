import { posix } from 'node:path';
import type { TurnPlan, TurnRequest } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import { GROK_HOME_LAUNCH_SCRIPT } from './grok-home-launch-script';

export interface GrokTurnTarget {
  readonly grokBin: string;

  // The entry's own args, which a turn keeps as the terminal does.
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;

  // The owner's Grok home on the daemon's machine, for a session whose spawn read none.
  readonly localHome: string;
}

// The session keeps this home for life, so a resumed turn finds its session there.
const SESSION_HOME_FOLDER = 'grok-home';

// The leader flags choose how a Grok terminal shares its background service, and a turn has none.
const TERMINAL_ONLY_FLAGS = new Set(['--leader', '--no-leader']);

export function planGrokTurn(request: TurnRequest, target: GrokTurnTarget): TurnPlan {
  if (request.sessionDirectory === undefined) {
    throw new AtcError(
      'unsupported_operation',
      "a Grok headless turn needs the session's folder on its host, and atc keeps none there",
      { problem: 'no_session_directory' },
    );
  }

  const home = `${request.sessionDirectory}/${SESSION_HOME_FOLDER}`;

  // Grok reads a relative GROK_HOME from the folder it runs in, as the terminal does.
  const ownerHome = posix.resolve(request.cwd, pickOwnerHome(request, target));

  return {
    bin: 'sh',
    args: [
      '-c',
      GROK_HOME_LAUNCH_SCRIPT,
      'sh',
      home,
      ownerHome,
      target.grokBin,
      ...target.args.filter((arg) => !TERMINAL_ONLY_FLAGS.has(arg)),
      '-p',
      '--output-format',
      'streaming-messages-json',
      ...(request.resume === undefined ? [] : ['-r', request.resume]),
      ...(request.outputSchema === undefined
        ? []
        : ['--json-schema', JSON.stringify(request.outputSchema)]),
    ],
    env: { ...target.env, GROK_HOME: home },
    stdin: request.prompt,
  };
}

function pickOwnerHome(request: TurnRequest, target: GrokTurnTarget): string {
  const entryHome = target.env['GROK_HOME'];

  return (
    request.agentHome ??
    (entryHome === undefined || entryHome === '' ? target.localHome : entryHome)
  );
}
