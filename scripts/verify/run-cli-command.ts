import type { Endpoints, RepoExec } from '@wringer/core';
import { z } from 'zod';
import { buildHomeCommand } from './build-home-command.ts';

// Both launch targets start their daemon in a run home under `root`, so the CLI runs on either.
const runRootSchema = z.object({ root: z.string().min(1) });

interface CLIRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export async function runCLICommand(
  exec: RepoExec,
  endpoints: Endpoints,
  cliEntry: string,
  argv: readonly string[],
): Promise<CLIRun> {
  const run = runRootSchema.parse(endpoints);

  const result = await exec(buildHomeCommand(run.root, [process.execPath, cliEntry, ...argv]));

  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}
