import type { TurnPlan, TurnRequest } from '@atc/plugin-api';
import { findFlagValue } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import { GROK_HOME_LAUNCH_SCRIPT } from './grok-home-launch-script';

export interface GrokTurnTarget {
  readonly grokBin: string;

  // The entry's own args, whose permission mode, model and tools a turn keeps.
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;

  // The owner's Grok home on the daemon's machine, for a session whose spawn read none.
  readonly localHome: string;
}

// The session keeps this home for life, so a resumed turn finds its session there.
const SESSION_HOME_FOLDER = 'grok-home';

export function planGrokTurn(request: TurnRequest, target: GrokTurnTarget): TurnPlan {
  if (request.sessionDirectory === undefined) {
    throw new AtcError(
      'unsupported_operation',
      "a Grok headless turn needs the session's folder on its host, and atc keeps none there",
      { problem: 'no_session_directory' },
    );
  }

  const home = `${request.sessionDirectory}/${SESSION_HOME_FOLDER}`;
  const ownerHome = request.agentHome ?? target.localHome;
  const permissionMode = findFlagValue(target.args, ['--permission-mode']);
  const model = request.model ?? findFlagValue(target.args, ['-m', '--model']);
  const tools = request.tools?.join(',') ?? findFlagValue(target.args, ['--tools']);

  return {
    bin: 'sh',
    args: [
      '-c',
      GROK_HOME_LAUNCH_SCRIPT,
      'sh',
      home,
      ownerHome,
      target.grokBin,
      '-p',
      '--output-format',
      'streaming-messages-json',
      ...(request.resume === undefined ? [] : ['-r', request.resume]),
      ...(request.outputSchema === undefined
        ? []
        : ['--json-schema', JSON.stringify(request.outputSchema)]),
      ...(model === null ? [] : ['-m', model]),
      ...(permissionMode === null ? [] : ['--permission-mode', permissionMode]),
      ...(tools === null ? [] : ['--tools', tools]),
    ],
    env: { ...target.env, GROK_HOME: home },
    stdin: request.prompt,
  };
}
