import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveHomeDir } from '@atcx/contract/light';
import { readOptionalText } from '@zgeoff/std';
import { buildTrialConfig } from './build-trial-config';

// The config travels in a variable, so no file of it outlives an interrupted run. The unit path
// hides a system-wide atc unit, which would leave atc waiting on a daemon that never starts here,
// and a worktree's .env could restore the session variables the test home strips.
const INSTALL_SCRIPT = [
  'mkdir -p "$HOME/.config/atc"',
  'printf "%s" "$ATC_TRIAL_CONFIG" > "$HOME/.config/atc/config.json"',
  'unset ATC_TRIAL_CONFIG',
  'export SYSTEMD_UNIT_PATH="$HOME/.config/systemd/user"',
  'exec bun --no-env-file "$ATC_CLI_ENTRY" "$@"',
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
        GH_CONFIG_DIR: resolveGHConfigDir(process.env, home),
      },
    },
  );

  return await child.exited;
}

// gh treats an empty variable as unset.
function resolveGHConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  const own = env['GH_CONFIG_DIR'];

  if (own !== undefined && own !== '') {
    return own;
  }

  const config = env['XDG_CONFIG_HOME'];
  const configHome = config === undefined || config === '' ? join(home, '.config') : config;

  return join(configHome, 'gh');
}

if (import.meta.main) {
  process.exitCode = await runTrial(Bun.argv.slice(2));
}
