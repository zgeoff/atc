import type { UnprivilegedUser } from '@atc/core/test-utils/resolve-unprivileged-user';
import type { CommandResult, CommandSpec } from '../index';

export async function runLocalCommand(
  spec: CommandSpec,
  user?: UnprivilegedUser,
): Promise<CommandResult> {
  const subprocess = Bun.spawn([...spec.argv], {
    cwd: spec.cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    ...(user === undefined ? {} : user),
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(subprocess.stdout).text(),
    new Response(subprocess.stderr).text(),
    subprocess.exited,
  ]);

  return { exitCode, stdout, stderr };
}
