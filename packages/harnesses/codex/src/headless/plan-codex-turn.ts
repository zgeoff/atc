import type { TurnPlan, TurnRequest } from '@atc/plugin-api';
import { SESSION_SKILLS_FOLDER, readSkillFiles } from '@atc/plugin-api';
import { buildCodexSessionHomeLaunch } from './build-codex-session-home-launch';

export interface CodexTurnTarget {
  readonly codexBin: string;

  // The entry's other args, which go before exec: `codex exec resume` refuses --profile after it,
  // and codex-cli 0.172.0 applies Codex's own options to exec and exec resume alike.
  readonly args: readonly string[];

  readonly env: Readonly<Record<string, string>>;

  // The entry's own model and sandbox choices, from its args.
  readonly model: string | null;
  readonly sandbox: string | null;
  readonly isSandboxBypassed: boolean;
}

const CODEX_SESSION_HOME_FOLDER = 'codex-session-home';
const OUTPUT_SCHEMA_FILE = 'codex-output-schema.json';

// `codex exec resume` takes no --sandbox, so every turn sets the sandbox as a config override. A
// headless turn skips Codex's git repository check, since no one can answer it.
export function planCodexTurn(request: TurnRequest, target: CodexTurnTarget): TurnPlan {
  const model = request.model ?? target.model;
  const schemaPath = `${request.directory}/${OUTPUT_SCHEMA_FILE}`;

  const isSandboxBypassed =
    request.permissionMode === undefined
      ? target.isSandboxBypassed
      : request.permissionMode === 'bypassPermissions';

  const argv = [
    target.codexBin,
    ...target.args,
    'exec',
    ...(request.resume === undefined ? [] : ['resume']),
    '--json',
    '--skip-git-repo-check',
    ...buildSandboxArgs(isSandboxBypassed, target.sandbox),
    ...(model === null ? [] : ['-m', model]),
    ...(request.effort === undefined
      ? []
      : ['-c', `model_reasoning_effort=${JSON.stringify(request.effort)}`]),
    ...(request.outputSchema === undefined ? [] : ['--output-schema', schemaPath]),
    ...(request.resume === undefined ? [] : [request.resume]),
    '-',
  ];

  const launch = buildCodexSessionHomeLaunch(
    `${request.directory}/${CODEX_SESSION_HOME_FOLDER}`,
    `${request.directory}/${SESSION_SKILLS_FOLDER}/skills`,
    argv,
  );

  return {
    bin: launch.bin,
    args: launch.args,
    env: target.env,
    stdin: request.prompt,
    files: {
      ...readSkillFiles(request.skills ?? []),
      ...(request.outputSchema === undefined
        ? {}
        : { [OUTPUT_SCHEMA_FILE]: JSON.stringify(request.outputSchema) }),
    },
  };
}

const BYPASS_FLAG = '--dangerously-bypass-approvals-and-sandbox';

function buildSandboxArgs(isSandboxBypassed: boolean, sandbox: string | null): readonly string[] {
  if (isSandboxBypassed) {
    return [BYPASS_FLAG];
  }

  return sandbox === null ? [] : ['-c', `sandbox_mode="${sandbox}"`];
}
