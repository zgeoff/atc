import { existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import {
  daemonPidFile,
  daemonSocketPath,
  dbFile,
  eventsSocketPath,
  mcpAuthDBFile,
  socketPath,
} from '@atc/config';
import { configFile, parseListenAddress } from '@atc/config/host';
import { buildExecutionTargets, startDaemon, startStderrLog } from '@atc/daemon';
import { makeDaemonReadySignal } from '@atc/lifecycle';
import type { HostServices } from '@atc/plugin-api';
import { createStateStore } from '@atc/store/open';
import { registerRefusedSQLiteName } from '@atc/store/sqlite';
import { resolveHomeDir, resolveStateDir } from '@atcx/contract/light';
import { createBackgroundWork } from '@zgeoff/std';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { buildShippedDaemonOptions } from '../plugins/build-shipped-daemon-options';
import { createShippedExecutionProvider } from '../plugins/create-shipped-execution-provider';
import { loadExecutionPlugins } from '../plugins/load-execution-plugins';
import { loadShippedConfig } from '../plugins/load-shipped-config';
import { createBuiltinSources } from '../sources/create-builtin-sources';
import { formatDaemonConfigProblems } from './format-daemon-config-problems';
import { parseDaemonOverrides } from './parse-daemon-overrides';
import { runConfigReload } from './run-config-reload';

interface DaemonInvocation {
  readonly listen: string | null;
  readonly tokenFile: string | null;
  readonly env: Record<string, string | undefined>;
  readonly loadHostServices: () => Promise<HostServices>;
}

export async function runDaemon(invocation: DaemonInvocation): Promise<void> {
  if ((invocation.listen === null) !== (invocation.tokenFile === null)) {
    console.error('atc daemon: --listen and --token-file go together');
    process.exit(1);
  }

  const listen = invocation.listen === null ? null : parseListenAddress(invocation.listen);

  if (listen !== null && !listen.ok) {
    console.error(`atc daemon: ${listen.message}`);
    process.exit(1);
  }

  const signalReady = makeDaemonReadySignal(invocation.env);

  // The daemon never opens the gateway's authorization database, by any
  // route, so an open of a file with its name fails in this process.
  registerRefusedSQLiteName(basename(mcpAuthDBFile));

  const hostServices = await invocation.loadHostServices();

  const config = loadShippedConfig(configFile, { writeMigration: true });

  const plugins = await loadExecutionPlugins(config.targets);

  const built = buildExecutionTargets(config.targets, (target) =>
    createShippedExecutionProvider({
      plugins,
      config: target,
      host: hostServices,
      stateDir: resolveStateDir(resolveHomeDir()),
      env: invocation.env,
      authProfiles: config.authProfiles,
    }),
  );

  const targetErrors = [...config.targetErrors, ...built.errors];

  const sources = createBuiltinSources({
    entries: config.sources,
    homeDir: resolveHomeDir(),
    host: hostServices,
  });

  for (const line of formatDaemonConfigProblems(config, targetErrors, sources.problems)) {
    console.error(line);
  }

  const adapters = buildAgentAdapters(config, hostServices);

  const stderrLog = await startStderrLog();

  // A daemon that fails to stop holds its lock and sockets, so the process ends anyway.
  const stopping = createBackgroundWork({
    onError: (error) => {
      console.error(error);
      process.exit(1);
    },
  });

  let handle: Awaited<ReturnType<typeof startDaemon>>;

  try {
    handle = await startDaemon(
      buildShippedDaemonOptions({
        socketPath: daemonSocketPath,
        reporterSocketPath: socketPath,
        eventsSocketPath,
        build: hostServices.build,
        adapters,
        defaultAgent: config.defaultAgent,
        stateDir: dirname(dbFile),
        openStore: () => createStateStore(dbFile),
        pidPath: daemonPidFile,
        hooks: config.hooks,
        targets: built.targets,
        defaultTarget: config.defaultTarget,
        targetErrors,
        principals: config.principals,
        sources: sources.sources,
        gitTransports: config.workspaces.gitTransports,
        gitCredentials: config.workspaces.gitCredentials,
        workspaceRoots: {
          root: config.workspaces.root,
          targetRoots: config.workspaces.targetRoots,
        },
        workspaceCleanup: config.workspaces.cleanup,
        ...(listen === null || invocation.tokenFile === null
          ? {}
          : { listen: { host: listen.host, port: listen.port, tokenFile: invocation.tokenFile } }),
        restoreFleetOnRestart: config.restoreFleetOnRestart,
        ...parseDaemonOverrides(invocation.env),
        onQuit: () => {
          stopping.run('flush the log and exit', async () => {
            await stderrLog.stop();

            process.exit(0);
          });
        },
      }),
    );
  } catch (error) {
    // The start releases everything it held before it throws these codes (a second daemon holds
    // the state directory, or the listener was refused), so a message and exit 1 are enough.
    const code: unknown = error instanceof Error ? Reflect.get(error, 'code') : null;

    if (error instanceof Error && (code === 'daemon_locked' || code === 'listen_refused')) {
      console.error(error.message);
      process.exit(1);
    }

    throw error;
  }

  signalReady();

  process.on('SIGHUP', () => {
    handle.refreshTokens();

    runConfigReload({
      handle,
      probeConfigFile: () => existsSync(configFile),
      loadConfig: () => loadShippedConfig(configFile, { writeMigration: true }),
      buildAdapters: (reloaded) => buildAgentAdapters(reloaded, hostServices),
      writeLine: (line) => {
        console.error(line);
      },
    });
  });

  process.on('SIGTERM', () => {
    stopping.run('stop the daemon', async () => {
      await handle.stop();
      await stderrLog.stop();

      process.exit(0);
    });
  });
}
