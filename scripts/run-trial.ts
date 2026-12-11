import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveHomeDir } from '@atcx/contract/light';
import { readOptionalText } from '@zgeoff/std';
import { buildTrialConfig } from './build-trial-config';

const INSTALL_SCRIPT =
  'mkdir -p "$HOME/.config/atc" && cp "$0" "$HOME/.config/atc/config.json" && exec bun "$ATC_CLI_ENTRY" "$@"';

// Runs atc from this checkout in a throwaway home, with a copy of a config minus its remote
// daemons, and passes the arguments after `--` to atc. The home, its daemon and its sessions go
// when atc exits.
export async function runTrial(argv: readonly string[]): Promise<number> {
  const parsed = parseArgs({
    args: [...argv],
    options: { config: { type: 'string' } },
    allowPositionals: true,
  });

  const home = resolveHomeDir();
  const configPath = parsed.values.config ?? join(home, '.config', 'atc', 'config.json');

  const text = await readOptionalText(configPath);

  if (text === undefined && parsed.values.config !== undefined) {
    process.stderr.write(`run-trial: no config file at ${configPath}\n`);

    return 1;
  }

  const staging = await mkdtemp(join(tmpdir(), 'atc-trial-config-'));

  const stagedConfig = join(staging, 'config.json');

  await writeFile(stagedConfig, buildTrialConfig(text ?? '{}'), { mode: 0o600 });

  const child = Bun.spawn(
    [
      'bash',
      join(import.meta.dir, 'with-test-home.sh'),
      'bash',
      '-c',
      INSTALL_SCRIPT,
      stagedConfig,
      ...parsed.positionals,
    ],
    {
      stdio: ['inherit', 'inherit', 'inherit'],

      // The test home moves the gh config too, and the GitHub source then lists nothing, so the
      // trial keeps your own gh sign-in.
      env: {
        ...process.env,
        GH_CONFIG_DIR: process.env['GH_CONFIG_DIR'] ?? join(home, '.config', 'gh'),
      },
    },
  );

  const exitCode = await child.exited;

  await rm(staging, { recursive: true, force: true });

  return exitCode;
}

if (import.meta.main) {
  process.exitCode = await runTrial(Bun.argv.slice(2));
}
