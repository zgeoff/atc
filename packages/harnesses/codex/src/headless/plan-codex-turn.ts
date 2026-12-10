import type { TurnPlan, TurnRequest } from '@atc/plugin-api';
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

  const argv = [
    target.codexBin,
    ...target.args,
    'exec',
    ...(request.resume === undefined ? [] : ['resume']),
    '--json',
    '--skip-git-repo-check',
    ...buildSandboxArgs(target),
    ...(model === null ? [] : ['-m', model]),
    ...(request.outputSchema === undefined ? [] : ['--output-schema', schemaPath]),
    ...(request.resume === undefined ? [] : [request.resume]),
    '-',
  ];

  const launch = buildCodexSessionHomeLaunch(
    `${request.directory}/${CODEX_SESSION_HOME_FOLDER}`,
    argv,
  );

  return {
    bin: launch.bin,
    args: launch.args,
    env: target.env,
    stdin: request.prompt,
    files:
      request.outputSchema === undefined
        ? {}
        : { [OUTPUT_SCHEMA_FILE]: JSON.stringify(request.outputSchema) },
  };
}

const BYPASS_FLAG = '--dangerously-bypass-approvals-and-sandbox';

function buildSandboxArgs(target: CodexTurnTarget): readonly string[] {
  if (target.isSandboxBypassed) {
    return [BYPASS_FLAG];
  }

  return target.sandbox === null ? [] : ['-c', `sandbox_mode="${target.sandbox}"`];
}
