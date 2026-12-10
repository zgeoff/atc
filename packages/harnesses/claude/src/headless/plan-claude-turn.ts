import type { TurnPlan, TurnRequest } from '@atc/plugin-api';

export interface ClaudeTurnTarget {
  readonly claudeBin: string;
  readonly permissionMode: string;
  readonly settings: string;

  // The atc-bridge mod, whose hooks report the turn to the daemon.
  readonly pluginDir: string;

  // The entry's own plugin folders, which come before the spawn's.
  readonly pluginDirs: readonly string[];

  // The entry's own tool inventory, which a spawn's tools replace.
  readonly tools?: readonly string[] | undefined;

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
  const pluginDirs = [...new Set([...target.pluginDirs, ...(request.pluginDirs ?? [])])];

  // --mcp-config, --plugin-dir and --tools take every value up to the next flag, so each value
  // list ends at a flag, and the prompt goes on stdin.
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
      ...(request.model === undefined ? [] : ['--model', request.model]),
      ...(request.effort === undefined ? [] : ['--effort', request.effort]),
      ...(PERMISSION_MODES.has(target.permissionMode)
        ? ['--permission-mode', target.permissionMode]
        : []),
      ...(target.mcpConfig === undefined ? [] : ['--mcp-config', target.mcpConfig]),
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
    files: {},
  };
}
