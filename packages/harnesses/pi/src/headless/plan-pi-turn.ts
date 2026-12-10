import type { TurnPlan, TurnRequest } from '@atc/plugin-api';
import { SESSION_SKILLS_FOLDER, readSkillFiles } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import { isOneOf } from '@zgeoff/std';
import { PI_THINKING_LEVELS } from '../config/constants';
import { PI_ENV, PI_HOST_COMMAND } from '../constants';
import type { PiTurnInput } from '../types';
import { pickPiTools } from './pick-pi-tools';

export interface PiTurnTarget {
  // The command that runs atc on the turn's host, which the host runs under.
  readonly atcArgv: readonly string[];

  // The entry's own args, after the host command.
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly apiKeyHelper: string | null;
}

export function planPiTurn(request: TurnRequest, target: PiTurnTarget): TurnPlan {
  const model = request.model;

  if (model === undefined) {
    throw new AtcError('bad_args', 'a pi turn needs a model');
  }

  const effort = request.effort;

  if (effort !== undefined && !isOneOf(effort, PI_THINKING_LEVELS)) {
    throw new AtcError(
      'unsupported_operation',
      `pi takes effort ${PI_THINKING_LEVELS.join(', ')}; got '${effort}'`,
    );
  }

  const files = readSkillFiles(request.skills ?? []);

  const input: PiTurnInput = {
    prompt: request.prompt,
    cwd: request.cwd,
    model,
    thinking: effort ?? null,
    tools: pickPiTools(request.permissionMode, request.tools),
    skills:
      Object.keys(files).length === 0
        ? []
        : [`${request.directory}/${SESSION_SKILLS_FOLDER}/skills`],
    outputSchema: request.outputSchema ?? null,
    abortUnfinished: request.previousFailure === 'stopped',
  };

  const [bin = 'atc', ...atcArgs] = target.atcArgv;

  return {
    bin,
    args: [...atcArgs, PI_HOST_COMMAND, ...target.args],
    env: {
      ...target.env,
      [PI_ENV.session]: request.session,
      [PI_ENV.turn]: String(request.turn),
      [PI_ENV.token]: request.turnToken,
      [PI_ENV.bridge]: request.bridgeSocket,
      ...(target.apiKeyHelper === null ? {} : { [PI_ENV.keyHelper]: target.apiKeyHelper }),
    },
    stdin: `${JSON.stringify(input)}\n`,
    files,
  };
}
