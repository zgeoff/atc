export function findProgramPath(
  bin: string,
  env: Readonly<Record<string, string>>,
  cwd: string,
): string | null {
  return Bun.which(bin, { PATH: env['PATH'] ?? '', cwd });
}
