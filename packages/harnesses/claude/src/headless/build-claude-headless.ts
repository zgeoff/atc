import type { GuestFile, HeadlessCapability, TurnPlan, TurnRequest } from '@atc/plugin-api';
import { findFlagValue } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import { parseClaudeDisallowedToolsFlag } from '../launch-args/parse-claude-disallowed-tools-flag';
import type { PlanClaudeGuestLaunch } from '../types';
import { createClaudeTurnReader } from './create-claude-turn-reader';
import { planClaudeTurn } from './plan-claude-turn';
import type { ClaudeTurnTarget } from './plan-claude-turn';

interface ClaudeHeadlessTarget extends Omit<
  ClaudeTurnTarget,
  'settings' | 'pluginDir' | 'model' | 'effort'
> {
  readonly agent: string;

  // The entry's own args, whose model and effort a turn takes as its terminal does.
  readonly args: readonly string[];

  // Each writes its file on first use, so an adapter that runs no turn writes neither.
  readonly settings: () => string;
  readonly pluginDir: () => string;

  readonly planGuestLaunch: PlanClaudeGuestLaunch;

  // The permission mode, tools, denied tools, model and effort of the args a guest launch runs,
  // when they differ from the entry's own.
  readonly guestTurn?: Pick<
    ClaudeTurnTarget,
    'permissionMode' | 'tools' | 'disallowedTools' | 'model' | 'effort'
  >;
}

export function buildClaudeHeadless(target: ClaudeHeadlessTarget): HeadlessCapability {
  return {
    planTurn: (request) =>
      request.guest === undefined
        ? planClaudeTurn(request, {
            ...buildTurnTarget(target),
            settings: target.settings(),
            pluginDir: target.pluginDir(),
          })
        : planGuestTurn(target, request, request.guest),
    createTurnReader: createClaudeTurnReader,
  };
}

function buildTurnTarget(
  target: ClaudeHeadlessTarget,
): Omit<ClaudeTurnTarget, 'settings' | 'pluginDir'> {
  return {
    claudeBin: target.claudeBin,
    permissionMode: target.permissionMode,
    pluginDirs: target.pluginDirs,
    ...(target.tools === undefined ? {} : { tools: target.tools }),
    disallowedTools: parseClaudeDisallowedToolsFlag(target.args),
    model: findFlagValue(target.args, ['--model']),
    effort: findFlagValue(target.args, ['--effort']),
  };
}

// A guest turn runs through its terminal's launch, so it takes the same sign-in and config folder.
// The entry's plugin folders lie on the daemon's host, so it leaves them out, as the terminal does.
function planGuestTurn(
  target: ClaudeHeadlessTarget,
  request: TurnRequest,
  guest: NonNullable<TurnRequest['guest']>,
): TurnPlan {
  // The turn's own files, such as its skills, which the launch's files don't hold.
  const turnFiles: Record<string, GuestFile> = {};

  const launch = target.planGuestLaunch(
    {
      prompt: request.prompt,
      resume: request.resume ?? false,
      ...(request.atcMCP === true ? { atcMCP: true } : {}),
    },
    guest,
    (paths) => {
      const turn = planClaudeTurn(request, {
        ...buildTurnTarget(target),
        ...target.guestTurn,
        pluginDirs: [],
        settings: paths.settings,
        pluginDir: paths.pluginDir,
        ...(paths.mcpConfig === null ? {} : { mcpConfig: paths.mcpConfig }),
      });

      Object.assign(turnFiles, turn.files);

      return [turn.bin, ...turn.args];
    },
  );

  if (launch === null) {
    throw new AtcError(
      'unsupported_operation',
      `agent '${target.agent}' plans no launch on this guest, so it runs no headless turn there`,
      { agent: target.agent, problem: 'no_guest_plan' },
    );
  }

  return {
    bin: launch.bin,
    args: launch.args,
    env: launch.env ?? {},
    stdin: request.prompt,
    files: { ...launch.files, ...turnFiles },
  };
}
