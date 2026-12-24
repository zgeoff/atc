import type { TurnPlan, TurnRequest } from '@atc/plugin-api';
import { SESSION_SKILLS_FOLDER, readSkillFiles } from '@atc/plugin-api';

export interface ClaudeTurnTarget {
  readonly claudeBin: string;

  // The entry's own mode, which the session's typed mode replaces.
  readonly permissionMode: string;
  readonly settings: string;

  // The atc-bridge mod, whose hooks report the turn to the daemon.
  readonly pluginDir: string;

  // The entry's own plugin folders, which come before the spawn's.
  readonly pluginDirs: readonly string[];

  // The entry's own tool inventory, which a spawn's tools replace.
  readonly tools?: readonly string[] | undefined;

  // The tool rules the entry's own args deny, which a turn keeps as its terminal does.
  readonly disallowedTools?: readonly string[];

  // The model and effort the entry's own args set, which a session's values replace.
  readonly model?: string | null;
  readonly effort?: string | null;

  readonly mcpConfig?: string;
}

const PERMISSION_MODES = new Set([
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
  'auto',
  'dontAsk',
]);

export function planClaudeTurn(request: TurnRequest, target: ClaudeTurnTarget): TurnPlan {
  const tools = request.tools ?? target.tools;
  const permissionMode = request.permissionMode ?? target.permissionMode;
  const model = request.model ?? target.model ?? null;
  const effort = request.effort ?? target.effort ?? null;
  const skills = request.skills ?? [];
  const disallowedTools = target.disallowedTools ?? [];

  // Claude has no flag that loads a skill folder, so the session's skills reach it as one plugin
  // folder of their own.
  const pluginDirs = [
    ...new Set([
      ...target.pluginDirs,
      ...(request.pluginDirs ?? []),
      ...(skills.length === 0 ? [] : [`${request.directory}/${SESSION_SKILLS_FOLDER}`]),
    ]),
  ];

  // --mcp-config, --plugin-dir, --tools and --disallowedTools take every value up to the next flag,
  // so each value list ends at a flag, and the prompt goes on stdin.
  return {
    bin: target.claudeBin,
    args: [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      ...(request.resume === undefined ? [] : ['--resume', request.resume]),
      ...(request.outputSchema === undefined
        ? []
        : ['--json-schema', JSON.stringify(request.outputSchema)]),
      ...(model === null ? [] : ['--model', model]),
      ...(effort === null ? [] : ['--effort', effort]),
      ...(PERMISSION_MODES.has(permissionMode) ? ['--permission-mode', permissionMode] : []),
      ...(target.mcpConfig === undefined ? [] : ['--mcp-config', target.mcpConfig]),
      ...(disallowedTools.length === 0 ? [] : ['--disallowedTools', ...disallowedTools]),
      '--settings',
      target.settings,
      '--tools',
      tools === undefined ? 'default' : tools.join(','),
      '--plugin-dir',
      target.pluginDir,
      ...pluginDirs.flatMap((directory) => ['--plugin-dir', directory]),
    ],
    env: {},
    stdin: request.prompt,
    files: readSkillFiles(skills),
  };
}
