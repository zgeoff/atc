import type { Provider } from '@earendil-works/pi-ai';
import { PI_ENV } from '../constants';
import { runPiHost } from './run-pi-host';

// A stop sends the host SIGTERM; the host stops its tools' commands, then exits as killed.
const SIGTERM_EXIT_CODE = 143;

// The pi host as its own process: it reads the turn from stdin, runs the entry's key helper, and
// stops its tools' commands when the daemon stops the turn.
export async function runPiHostProcess(providers: readonly Provider[]): Promise<number> {
  const stdin = await Bun.stdin.text();

  const helper = process.env[PI_ENV.keyHelper];
  const credential = helper === undefined || helper === '' ? null : await readHelperOutput(helper);
  const tools: { stop: (() => Promise<void>) | null } = { stop: null };

  const exitStopped = async (): Promise<void> => {
    try {
      await tools.stop?.();
    } finally {
      process.exit(SIGTERM_EXIT_CODE);
    }
  };

  process.once('SIGTERM', () => {
    void exitStopped();
  });

  return runPiHost({
    processEnv: process.env,
    cwd: process.cwd(),
    credential: credential === '' ? null : credential,
    stdin,
    providers,
    onToolsStop: (stop) => {
      tools.stop = stop;
    },
    writeStdout: (line) => {
      process.stdout.write(`${line}\n`);
    },
    writeStderr: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
}

async function readHelperOutput(helper: string): Promise<string> {
  const child = Bun.spawn(['sh', '-c', helper], { stdout: 'pipe', stderr: 'inherit' });

  const output = await new Response(child.stdout).text();

  await child.exited;

  return output.trim();
}
