import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveHomeDir } from '@atcx/contract/light';
import { readOptionalText } from '@zgeoff/std';
import { buildTrialConfig } from './build-trial-config';

// The config travels in a variable, so no file of it outlives an interrupted run, and the variable
// is unset before atc starts. The unit path keeps atc from finding a system-wide atc unit and
// waiting on a daemon that never starts in the throwaway home.
const INSTALL_SCRIPT = [
  'mkdir -p "$HOME/.config/atc"',
  'printf "%s" "$ATC_TRIAL_CONFIG" > "$HOME/.config/atc/config.json"',
  'unset ATC_TRIAL_CONFIG',
  'export SYSTEMD_UNIT_PATH="$HOME/.config/systemd/user"',
  'exec bun "$ATC_CLI_ENTRY" "$@"',
].join(' && ');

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

  const config = buildTrialConfig(text, home);

  const child = Bun.spawn(
    [
      'bash',
      join(import.meta.dir, 'with-test-home.sh'),
      'bash',
      '-c',
      INSTALL_SCRIPT,
      'run-trial',
      ...parsed.positionals,
    ],
    {
      stdio: ['inherit', 'inherit', 'inherit'],
      env: {
        ...process.env,
        ATC_TRIAL_CONFIG: config,

        // The test home moves the gh config too, and the GitHub source then lists nothing.
        GH_CONFIG_DIR:
          process.env['GH_CONFIG_DIR'] ??
          join(process.env['XDG_CONFIG_HOME'] ?? join(home, '.config'), 'gh'),
      },
    },
  );

  return await child.exited;
}

if (import.meta.main) {
  process.exitCode = await runTrial(Bun.argv.slice(2));
}
