import { resolvePaths } from '@atc/config/host';
import { buildExecutionTargets, startDaemon } from '@atc/daemon';
import type { DaemonHandle } from '@atc/daemon';
import { buildTestStoreOptions } from '@atc/daemon/test-utils/build-test-store-options';
import { registerTestCleanup, updateEnv, waitFor } from '@zgeoff/testing';
import { buildAgentAdapters } from '../agents/build-agent-adapters';
import { createHostServices } from '../daemon/create-host-services';
import { buildShippedDaemonOptions } from '../plugins/build-shipped-daemon-options';
import { createShippedExecutionProvider } from '../plugins/create-shipped-execution-provider';
import { loadExecutionPlugins } from '../plugins/load-execution-plugins';
import { loadShippedConfig } from '../plugins/load-shipped-config';
import { createBuiltinSources } from '../sources/create-builtin-sources';
import type { TUIHarness } from './start-tui-harness';

// A client booted in the harness home attaches to a daemon already listening on the home's
// sockets, so running one here keeps the client from spawning a daemon process of its own.
export async function startTUIDaemon(
  tui: Pick<TUIHarness, 'env' | 'home' | 'stop'>,
): Promise<DaemonHandle> {
  // A local session takes this process's environment, and the stand-in
  // agents read their scenario files from the HOME it holds.
  for (const name of ['HOME', 'XDG_RUNTIME_DIR', 'PATH'] as const) {
    updateEnv(name, tui.env[name]);
  }

  const paths = resolvePaths(tui.env);
  const host = createHostServices({ log: () => {} });
  const config = loadShippedConfig(paths.configFile, { home: tui.home, state: paths.stateDir });

  const plugins = await loadExecutionPlugins(config.targets);

  const targets = buildExecutionTargets(config.targets, (target) =>
    createShippedExecutionProvider({
      plugins,
      config: target,
      host,
      stateDir: paths.stateDir,
      env: tui.env,
      authProfiles: config.authProfiles,
    }),
  );

  const sources = createBuiltinSources({ entries: config.sources, homeDir: tui.home, host });

  // No pid file, since the harness stops the daemon that file names, and
  // this daemon is the test's own process.
  const daemon = await startDaemon(
    buildShippedDaemonOptions({
      socketPath: paths.daemonSocketPath,
      reporterSocketPath: paths.socketPath,
      eventsSocketPath: paths.eventsSocketPath,
      statusPath: paths.statusFile,
      ...buildTestStoreOptions(paths.dbFile),
      build: host.build,
      adapters: buildAgentAdapters(config, host),
      defaultAgent: config.defaultAgent,
      targets: targets.targets,
      defaultTarget: config.defaultTarget,
      sources: sources.sources,
      gitTransports: config.workspaces.gitTransports,
      gitCredentials: config.workspaces.gitCredentials,
      workspaceRoots: { root: config.workspaces.root, targetRoots: config.workspaces.targetRoots },
      homeDir: tui.home,
      log: () => {},
    }),
  );

  // A client that sees its daemon go starts a daemon process of its own, so
  // the harness kills the client and the daemon waits until its connection
  // closes before it stops.
  registerTestCleanup(async () => {
    await tui.stop();

    await waitFor(
      () => {
        if (daemon.countClients() > 0) {
          throw new Error('a client is still connected');
        }
      },
      { timeoutMs: 1000 },
    ).catch(() => {});

    await daemon.stop();
  });

  return daemon;
}
