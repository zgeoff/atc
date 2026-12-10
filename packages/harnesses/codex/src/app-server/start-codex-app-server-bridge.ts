import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCleanEnv } from '@atc/config';
import type { MessageBridge, MessageBridgeRequest, SpawnPlan } from '@atc/plugin-api';
import type { Subprocess } from 'bun';
import { AppServerError } from './app-server-error';
import { createAppServerBridge } from './create-app-server-bridge';
import type { AppServerConnection } from './create-app-server-connection';
import { createAppServerConnection } from './create-app-server-connection';

export interface CodexAppServerLaunch {
  readonly bin: string;
  readonly planTerminal: (remote: string, thread: string) => SpawnPlan;

  // The command that runs the server's argv, such as one that gives it a Codex home of its own.
  readonly planServer?: (argv: readonly string[]) => {
    readonly bin: string;
    readonly args: readonly string[];
  };
  readonly listenTimeoutMs?: number;
  readonly stopGraceMs?: number;
  readonly retryMs?: { readonly first: number; readonly max: number };
}

const LISTEN_POLL_MS = 50;
const STOP_GRACE_MS = 5000;

export async function startCodexAppServerBridge(
  request: MessageBridgeRequest,
  launch: CodexAppServerLaunch,
): Promise<MessageBridge> {
  mkdirSync(request.directory, { recursive: true, mode: 0o700 });

  const socket = join(request.directory, 'codex.sock');
  const pidFile = join(request.directory, 'app-server.pid');
  const env = readCleanEnv(request.env, request.withheldEnv);
  const bin = Bun.which(launch.bin, { PATH: env['PATH'] ?? '', cwd: request.cwd }) ?? launch.bin;
  const listenArgs = ['app-server', '--listen', `unix://${socket}`];
  const attempts = Math.ceil((launch.listenTimeoutMs ?? 10_000) / LISTEN_POLL_MS);
  let server: Subprocess | null = null;
  let stopped = false;

  await killOrphanedServer(pidFile, listenArgs.join(' '), launch.stopGraceMs ?? STOP_GRACE_MS);

  const openConnection = async (): Promise<AppServerConnection> => {
    if (stopped) {
      throw new AppServerError(-1, 'the bridge stopped');
    }

    if (server === null || server.exitCode !== null || server.signalCode !== null) {
      rmSync(socket, { force: true });

      const command = launch.planServer?.([bin, ...listenArgs]) ?? { bin, args: listenArgs };

      server = Bun.spawn([command.bin, ...command.args], {
        cwd: request.cwd,
        env,
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: Bun.file(join(request.directory, 'app-server.log')),
      });

      writeFileSync(pidFile, String(server.pid));
    }

    const running = server;

    for (let attempt = 1; ; attempt += 1) {
      try {
        return await createAppServerConnection(`ws+unix://${socket}`);
      } catch (error) {
        if (running.exitCode !== null || running.signalCode !== null || attempt >= attempts) {
          throw error;
        }

        await Bun.sleep(LISTEN_POLL_MS);
      }
    }
  };

  const resumeThread = typeof request.options.resume === 'string' ? request.options.resume : null;

  const bridge = createAppServerBridge({
    session: request.session,
    cwd: request.cwd,
    host: request.host,
    openConnection,
    resumeThread,
    unconfirmedFile: join(request.directory, 'unconfirmed-sends.json'),
    ...(request.options.model === undefined ? {} : { model: request.options.model }),
    ...(request.options.effort === undefined ? {} : { effort: request.options.effort }),
    ...(request.options.permissionMode === undefined
      ? {}
      : { permissionMode: request.options.permissionMode }),
    ...(launch.retryMs === undefined ? {} : { retryMs: launch.retryMs }),
  });

  const stop = async () => {
    stopped = true;

    bridge.stop();

    const running = server;

    server = null;

    if (running !== null) {
      running.kill();

      const exited = await Promise.race([
        running.exited,
        Bun.sleep(launch.stopGraceMs ?? STOP_GRACE_MS),
      ]);

      if (exited === undefined) {
        running.kill('SIGKILL');

        await running.exited;
      }
    }

    rmSync(socket, { force: true });
    rmSync(pidFile, { force: true });
  };

  let thread: string;

  try {
    thread = await bridge.open();
  } catch (error) {
    await stop();

    throw error;
  }

  return {
    plan: launch.planTerminal(`unix://${socket}`, thread),
    startDelivery: () => {
      bridge.startDelivery();
    },
    updateThread: (next) => {
      bridge.updateThread(next);
    },
    stop,
  };
}

// The OS may reuse a pid, so only kill it while it still runs this session's server command.
async function killOrphanedServer(
  pidFile: string,
  command: string,
  graceMs: number,
): Promise<void> {
  if (!existsSync(pidFile)) {
    return;
  }

  const pid = Number(readFileSync(pidFile, 'utf8').trim());

  if (Number.isInteger(pid) && pid > 0) {
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      const args = await readProcessArgs(pid);

      if (!args.includes(command)) {
        break;
      }

      try {
        process.kill(pid, signal);
      } catch {
        break;
      }

      const exited = await waitForExit(pid, graceMs);

      if (exited) {
        break;
      }

      if (signal === 'SIGKILL') {
        throw new AppServerError(
          -1,
          `the App Server ${pid} an earlier daemon left running for this session did not exit`,
        );
      }
    }
  }

  rmSync(pidFile, { force: true });
}

function readProcessArgs(pid: number): Promise<string> {
  const ps = Bun.spawn(['ps', '-o', 'args=', '-p', String(pid)], { stderr: 'ignore' });

  return new Response(ps.stdout).text();
}

async function waitForExit(pid: number, waitMs: number): Promise<boolean> {
  const attempts = Math.ceil(waitMs / LISTEN_POLL_MS);

  for (let attempt = 0; ; attempt += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }

    if (attempt >= attempts) {
      return false;
    }

    await Bun.sleep(LISTEN_POLL_MS);
  }
}
