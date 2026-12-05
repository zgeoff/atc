import { corePaths } from './core-paths.ts';

// Globs are root-relative, as `git ls-files` prints them, and match with Bun.Glob. Name each
// package here, in the core paths or in the ignore list, never with a glob over every package, so
// a new package stays unmapped until you place it.

// The packages and app folders that the TUI journeys drive.
const tui = ['packages/tui/**', 'packages/app/src/tui/**'];

// The verify tool itself: its CLI, commands, registry, path map and targets. Only the first smoke
// journey checks it.
const verifyToolPaths = ['scripts/verify/*.ts'];

// Each feature's own folders and files, including its own files inside the core paths: a change
// there runs that feature's journey as well as the smoke journeys.
const ownPaths = {
  'docker-target': ['packages/execution/docker/**', 'scripts/test-utils/run-docker-daemon.ts'],

  'spawn-session': tui,
  'session-list-leader': tui,
  'kill-forget': tui,
  'events-stream': ['packages/app/src/events/**'],

  'mcp-fleet-tools': ['packages/mcp/**', 'packages/fleet-api/**'],
  'session-messages': ['packages/fleet-api/**', 'packages/reporters/**'],
  'cli-send': ['packages/app/src/{send,message-get}/**', 'packages/client/**'],
  'remote-mcp-http': ['packages/mcp/**', 'packages/app/src/{auth,mcp,service-token}/**'],
  'gateway-routing': [
    'packages/gateway/**',
    'packages/app/src/gateway.ts',
    'packages/app/src/gateway/**',
  ],
} as const satisfies Record<string, readonly string[]>;

export type FeatureName = keyof typeof ownPaths;

// The journeys that run for a change to the core paths or to any feature's files: a session spawns
// from the TUI and shows in the list, and the MCP tools drive a session. The first one also checks
// the verify tool.
export const smokeFeatures = [
  'spawn-session',
  'mcp-fleet-tools',
] as const satisfies readonly FeatureName[];

const [firstSmokeFeature] = smokeFeatures;
const everyOwnPath = Object.values(ownPaths).flat();

export const featurePaths = {
  'docker-target': buildFeaturePaths('docker-target'),
  'spawn-session': buildFeaturePaths('spawn-session'),
  'session-list-leader': buildFeaturePaths('session-list-leader'),
  'kill-forget': buildFeaturePaths('kill-forget'),
  'events-stream': buildFeaturePaths('events-stream'),
  'mcp-fleet-tools': buildFeaturePaths('mcp-fleet-tools'),
  'session-messages': buildFeaturePaths('session-messages'),
  'cli-send': buildFeaturePaths('cli-send'),
  'remote-mcp-http': buildFeaturePaths('remote-mcp-http'),
  'gateway-routing': buildFeaturePaths('gateway-routing'),
} as const satisfies Record<FeatureName, readonly string[]>;

function buildFeaturePaths(name: FeatureName): string[] {
  const isSmoke = smokeFeatures.some((smokeName) => smokeName === name);

  return [
    ...new Set([
      ...ownPaths[name],
      ...(name === firstSmokeFeature ? verifyToolPaths : []),
      ...(isSmoke ? [...corePaths, ...everyOwnPath] : []),
    ]),
  ];
}

// Names each package folder that no glob places. A glob places a package only when each folder on
// its path is spelled out, or listed in a brace group such as `packages/{fir,spruce}`, and the glob
// matches one of the package's files.
export function getUnplacedPackages(
  trackedFiles: readonly string[],
  packageFolders: readonly string[],
  placedGlobs: readonly string[],
): string[] {
  return packageFolders.filter((folder) => {
    const folderParts = folder.split('/');

    const globs = placedGlobs
      .filter((glob) => {
        const globParts = glob.split('/');

        return folderParts.every((part, index) => {
          const globPart = globParts[index];

          const spelledOut =
            globPart !== undefined && globPart.startsWith('{') && globPart.endsWith('}')
              ? globPart.slice(1, -1).split(',')
              : [globPart];

          return spelledOut.includes(part);
        });
      })
      .map((glob) => new Bun.Glob(glob));

    return !trackedFiles.some(
      (path) => path.startsWith(`${folder}/`) && globs.some((glob) => glob.match(path)),
    );
  });
}

export const ignoredPaths = [
  // 1. No runtime effect: prose and tests. Never `**/*.md`: a package may read markdown at run time.
  'docs/**',
  '**/README.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'CLAUDE.md',
  'LICENSE',
  '**/*.test.ts',
  'packages/app/e2e/**',

  // 2. Build, lint, CI and editor wiring, which Bun never reads when it runs the source.
  '**/tsconfig*.json',
  'bunfig.toml',
  'rig.config.ts',
  'knip.json',
  '.oxlintrc*.json',
  '.oxfmtrc.json',
  '.formatignore',
  '.editorconfig',
  '.gitattributes',
  '.gitignore',
  '.gitleaks.toml',
  '.git-blame-ignore-revs',
  '.coderabbit.yaml',
  'commitlint.config.js',
  'lefthook.yml',
  'audit-ignores.json',
  'bun-test-timings.json',
  'socket.yml',
  'review.json',
  'renovate.json',
  'patches/**',
  '.agents/**',
  '.claude/**',
  '.codex/**',
  '.github/**',
  '.vscode/**',
  'scripts/{build,check,collect,declaration,find,install,load,pack,pick,probe,publish,read,record,restore,run,stage,test,write}-*',
  'scripts/{deadcode.ts,with-e2e-paths.sh,disable-baseline.json}',
  'scripts/verify-gate/**',

  // 3. The files that Renovate and release-please change, so a dependency bump needs no verdict.
  //    Each manifest is named, so a new package's manifest stays unmapped.
  'package.json',
  'packages/{app,client,config,contract,core,daemon,fleet-api,gateway,lifecycle,mcp,plugin-api,protocol,reporters,store,tui}/package.json',
  'packages/harnesses/{claude,codex,grok}/package.json',
  'packages/execution/{docker,imp,local,sprites}/package.json',
  'packages/sources/{dirs,git,github}/package.json',
  'bun.lock',
  '.bun-version',
  '.release-please-manifest.json',
  'release-please-config.json',

  // 4. Code that no journey runs: the dev shim and the installer (the journeys run the CLI's
  //    source), the Claude Code mod, the imp and sprites targets, the smoke script, and the files
  //    that build the README hero.
  'mods/**',
  'bin/atc',
  'install.sh',
  'packages/execution/imp/**',
  'packages/execution/sprites/**',
  'scripts/smoke/**',
  'scripts/smoke-client.mjs',
  'scripts/storyboard/**',
  'scripts/{harmless-input-fields,is-breaking-marked}.ts',

  // 5. Test doubles that only tests load.
  'packages/client/src/test-utils/serve-stub-daemon.ts',
  'packages/daemon/src/test-utils/start-test-screen-model.ts',

  // 6. Scripts that generate or check what CI publishes, or warm a cache.
  'scripts/test-utils/{build-contract-schemas,build-warmup-report,run-docker-warmup}.ts',
] as const;
