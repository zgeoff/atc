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

  const guest = request.guest;

  if (guest?.atc === null) {
    throw new AtcError(
      'unsupported_operation',
      "a pi turn runs atc's own pi host, and the turn's target has no atc in its guest",
      { problem: 'no_guest_atc' },
    );
  }

  const [bin = 'atc', ...atcArgs] = guest === undefined ? target.atcArgv : [guest.atc];

  // A remote turn takes its host's broker credential, and the key helper is a command on the
  // daemon's machine, so only a local turn runs it.
  const keyHelper = guest === undefined ? target.apiKeyHelper : null;

  return {
    bin,
    args: [...atcArgs, PI_HOST_COMMAND, ...target.args],
    env: {
      ...target.env,
      ...guest?.auth?.profileEnv,
      ...guest?.auth?.env,
      [PI_ENV.session]: request.session,
      [PI_ENV.turn]: String(request.turn),
      [PI_ENV.token]: request.turnToken,
      ...(keyHelper === null ? {} : { [PI_ENV.keyHelper]: keyHelper }),
    },
    stdin: `${JSON.stringify(input)}\n`,
    files,
  };
}
