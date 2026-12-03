import { mkdir } from 'node:fs/promises';
import type {
  CommandResult,
  CommandSpec,
  ExecutionCapabilities,
  ExecutionCapability,
  HarnessSpec,
} from '@atc/plugin-api';
import { buildStubMemoryProvider } from './build-stub-memory-provider';
import type { StubMemoryProvider } from './build-stub-memory-provider';

type StubDirCall =
  | { readonly op: 'transfer'; readonly directory: string; readonly bytes: number }
  | { readonly op: 'run'; readonly argv: readonly string[]; readonly cwd: string };

interface StubDirOptions {
  readonly kind?: string;

  readonly onSpawn?: (spec: HarnessSpec) => void;

  readonly lacking?: readonly ExecutionCapability[];

  readonly afterTransfer?: (directory: string) => Promise<void>;
}

interface StubDirProvider extends Omit<StubMemoryProvider, 'harnesses'> {
  readonly calls: StubDirCall[];

  readonly harnesses: HarnessSpec[];
}

export function buildStubDirProvider(options: StubDirOptions = {}): StubDirProvider {
  const calls: StubDirCall[] = [];
  const harnesses: HarnessSpec[] = [];

  const lacking = new Set(options.lacking);

  const capabilities: ExecutionCapabilities = {
    spawn: !lacking.has('spawn'),
    attach: !lacking.has('attach'),
    input: !lacking.has('input'),
    resize: !lacking.has('resize'),
    kill: !lacking.has('kill'),
    transfer: !lacking.has('transfer'),
    run: !lacking.has('run'),
    headless: false,
    suspend: false,
    destroy: false,
    relay: false,
  };

  const memory = buildStubMemoryProvider({
    kind: options.kind ?? 'fixture-dir',
    capabilities,
    onSpawn: (spec) => {
      harnesses.push(spec);
      options.onSpawn?.(spec);
    },
    transferArchive: async (archive, directory) => {
      calls.push({ op: 'transfer', directory, bytes: archive.byteLength });

      await mkdir(directory, { recursive: true });

      const subprocess = Bun.spawn(['tar', '-x', '-f', '-', '-C', directory], {
        stdin: archive,
        stdout: 'ignore',
        stderr: 'pipe',
      });

      const [stderr, exitCode] = await Promise.all([
        new Response(subprocess.stderr).text(),
        subprocess.exited,
      ]);

      if (exitCode !== 0) {
        throw new Error(`tar exited ${exitCode} unpacking into ${directory}: ${stderr}`);
      }

      await options.afterTransfer?.(directory);
    },
    runCommand: async (spec: CommandSpec): Promise<CommandResult> => {
      calls.push({ op: 'run', argv: spec.argv, cwd: spec.cwd });

      // The command inherits the daemon's environment as it stands now, which
      // a spawn without an env option would take only from process start.
      const subprocess = Bun.spawn([...spec.argv], {
        cwd: spec.cwd,
        env: process.env,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      });

      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(subprocess.stdout).text(),
        new Response(subprocess.stderr).text(),
        subprocess.exited,
      ]);

      return { exitCode, stdout, stderr };
    },
    suspendHost: (host) =>
      Promise.reject(new Error(`the fixture-dir provider cannot suspend host ${host}`)),
    destroyHost: (host) =>
      Promise.reject(new Error(`the fixture-dir provider cannot destroy host ${host}`)),
  });

  return { ...memory, calls, harnesses };
}
