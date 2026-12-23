import { tmpdir } from 'node:os';
import type { GitCredentialHosts, InvalidGitTransports } from '@atc/config';
import type { AgentID } from '@atc/core';
import { normalizePluginDir, readSkillFolderProblem } from '@atc/plugin-api';
import type { DaemonAnswer } from '@atc/protocol';
import type { StateStore } from '@atc/store';
import type { SessionDescriptor, SessionID, SpawnWorkspaceSource } from '@atcx/contract';
import { AtcError, resolveHomeDir } from '@atcx/contract/light';
import type { Clock } from '@zgeoff/std';
import type { TargetAccess } from '../auth/build-target-access-from-grants';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import { formatLogField } from '../logging/format-log-field';
import type { IdempotencyLedger, KeyedRequest } from '../transport/create-idempotency-ledger';
import type { LiveDefaults, SpawnParams } from '../types';
import { buildDefaultWorkspaceDir } from '../workspace/build-default-workspace-dir';
import { materializeWorkspace } from '../workspace/materialize-workspace';
import { readHostGitIdentity } from '../workspace/read-host-git-identity';
import { readSourceRepo } from '../workspace/read-source-repo';
import { requireGitCredential } from '../workspace/require-git-credential';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import type { SessionTurns, TurnReservation } from './create-session-turns';
import { createSpawnReplay } from './create-spawn-replay';
import { mintSessionID } from './mint-session-id';
import { requirePluginDirsOnTarget } from './require-plugin-dirs-on-target';
import type { SpawnHostAccess, SpawnMaterializer } from './spawn-materializer';

interface SpawnServiceDeps {
  readonly manager: Pick<
    SessionManager,
    | 'sessions'
    | 'background'
    | 'collectDescriptors'
    | 'spawn'
    | 'writeFleet'
    | 'requireExecution'
    | 'findExecutionRefusal'
    | 'requireAgentTarget'
    | 'findSessionAdapter'
    | 'log'
  >;
  readonly turns: Pick<SessionTurns, 'reserveTurn'>;
  readonly store: Pick<StateStore, 'loadFleet' | 'readTurn' | 'recordSpawnDir'> &
    Parameters<typeof materializeWorkspace>[1]['store'];
  readonly clock: Pick<Clock, 'now' | 'schedule'>;
  readonly ledger: Pick<IdempotencyLedger, 'run'>;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;

  readonly gitTransports: readonly string[] | InvalidGitTransports;
  readonly gitCredentials: GitCredentialHosts;

  readonly defaults: Readonly<LiveDefaults>;

  readonly workspaceRoots?: Readonly<{
    root: string | null;
    targetRoots: ReadonlyMap<string, string>;
  }>;

  readonly homeDir?: string;
}

export interface SpawnService {
  readonly spawnSession: (
    plan: () => SpawnParams,
    keyed: KeyedRequest | null,
    access: TargetAccess | null,
  ) => Promise<DaemonAnswer<'session.spawn'>>;

  readonly resolveSpawnParent: (id: SessionID) => SessionID | 'missing';

  readonly resolveSpawnTarget: (requested: string | undefined) => string;

  readonly requireWorkspaceTarget: (target: string) => void;

  readonly buildDefaultWorkspaceDir: (
    target: string,
    source: Extract<SpawnWorkspaceSource, { kind: 'git' }>,
  ) => string;

  readonly requireAgentTarget: (agent: AgentID, target: string) => void;

  readonly requirePluginDirs: (
    target: string,
    configured: readonly string[],
    requested: readonly string[],
  ) => string[];

  readonly requireSkills: (skills: readonly string[]) => string[];
}

interface SpawnedSession {
  readonly descriptor: SessionDescriptor;

  // The turn the spawn started, for a session whose agent reports turns.
  readonly turn: number | null;
}

interface SpawnedWorkspace {
  readonly materialize: SpawnMaterializer | null;

  // The workspace's GitHub repo as `owner/name`, or null when it has none; undefined when the spawn
  // names no workspace source.
  readonly repo: string | null | undefined;
}

interface MaterializeSpawnWorkspaceOptions {
  readonly params: SpawnParams;
  readonly id: SessionID;
  readonly source: SpawnWorkspaceSource;
  readonly host: SpawnHostAccess;
  readonly targetIdentity: string;
}

export function createSpawnService(deps: SpawnServiceDeps): SpawnService {
  const manager = deps.manager;
  const store = deps.store;
  const clock = deps.clock;
  const ledger = deps.ledger;
  const findRuntime = deps.findRuntime;
  const turns = deps.turns;
  const gitTransports = deps.gitTransports;
  const gitCredentials = deps.gitCredentials;
  const workspaceRoots = deps.workspaceRoots;
  const homeDir = deps.homeDir;
  const replay = createSpawnReplay({ manager: deps.manager, store: deps.store });

  // Only a remote target's broker grants a repo, so a path on the local target reads no origin.
  const readSpawnRepo = (
    params: SpawnParams,
    source: SpawnWorkspaceSource | null,
  ): Promise<string | null | undefined> => {
    if (source === null) {
      return Promise.resolve(undefined);
    }

    const binding = { target: params.target, targetIdentity: null };

    if (source.kind === 'path' && !manager.requireExecution(binding, 'spawn').provider.remote) {
      return Promise.resolve(null);
    }

    return readSourceRepo(source);
  };

  const materializeSpawnWorkspace = async (options: MaterializeSpawnWorkspaceOptions) => {
    const binding = { target: options.params.target, targetIdentity: options.targetIdentity };
    const bound = manager.requireExecution(binding, 'run');

    requireGitCredential(options.source, gitCredentials);

    return materializeWorkspace(
      {
        sessionID: options.id,
        target: options.params.target,
        directory: options.params.cwd,
        source: options.source,
        inPlace: bound.provider.kind === 'local-pty',
        autoDir: options.params.autoDir,
      },
      {
        requireProvider: (capability) => manager.requireExecution(binding, capability).provider,
        store,
        log: (line) => {
          manager.log(line);
        },
        readyHost: options.host.readyHost,
        removeClaim: options.host.removeClaim,
        stagingRoot: tmpdir(),
        timer: options.host.timer,
        gitTransports,
        gitCredentials,
        clock,

        cloneOnTarget: bound.provider.cloneOnTarget === true,
        ...(bound.provider.hostGitIdentity === true
          ? { gitIdentity: await readHostGitIdentity() }
          : {}),
      },
    );
  };

  const getDescriptor = (id: SessionID): SessionDescriptor => {
    const descriptor = manager.collectDescriptors().find((x) => x.id === id);

    if (descriptor === undefined) {
      throw new Error(`descriptor for unknown session ${id}`);
    }

    return descriptor;
  };

  const startSpawnedSession = async (
    params: SpawnParams,
    id: SessionID,
    workspace: SpawnedWorkspace,
    requireInReach: () => void,
  ): Promise<SpawnedSession> => {
    const answered: {
      descriptor: SessionDescriptor | null;
      reportsTurns: boolean;
      reservation: TurnReservation | null;
      turn: number | null;
    } = { descriptor: null, reportsTurns: false, reservation: null, turn: null };

    await manager.spawn({
      cwd: params.cwd,
      name: params.name,
      prompt: params.prompt,
      cols: params.cols,
      rows: params.rows,
      resume: params.resume,
      namedBy: params.namedBy,
      agent: params.agent,
      parent: params.parent,
      spawner: params.spawner,
      spawnerPrincipal: params.spawnerPrincipal ?? null,
      atcAccess: params.atcAccess,
      overrides: params.overrides,
      id,
      target: params.target,
      materialize: workspace.materialize,
      repo: workspace.repo,
      requireInReach,
      autoDir: params.autoDir,
      scope: params.scope,
      mode: params.mode,
      outputSchema: params.outputSchema,

      // A headless session's first turn takes number 1 and the head of its queue as the session is
      // listed, so a prompt another caller sends while the spawn finishes runs after it.
      listed:
        params.mode === 'headless'
          ? (session) => {
              answered.reservation = turns.reserveTurn(session.id, params.prompt);
            }
          : null,
      answer: async (session) => {
        const runtime = findRuntime(session.id);

        if (runtime !== undefined) {
          runtime.pendingLastUsed = true;
        }

        manager.background.run(
          `spawn-dir event=unrecorded session=${formatLogField(session.id)}`,
          () =>
            store.recordSpawnDir(
              session.cwd,
              { target: session.target, targetIdentity: session.targetIdentity },
              clock.now(),
            ),
        );

        answered.descriptor = getDescriptor(session.id);
        answered.reportsTurns = manager.findSessionAdapter(session)?.reportsTurns === true;

        // The answer is the spawn's last step, so a first turn the store cannot hold unwinds the
        // spawn, and a retry with the same key finds no session left behind.
        if (answered.reservation !== null) {
          answered.turn = await answered.reservation.write(null);
        }
      },
    });

    if (answered.descriptor === null) {
      throw new Error(`the spawn of session ${id} returned without its answer`);
    }

    // A headless session starts its first turn as soon as it exists. A terminal's first prompt is
    // its first turn, which its agent reports as it starts.
    if (params.mode === 'headless') {
      return { descriptor: answered.descriptor, turn: answered.turn };
    }

    return {
      descriptor: answered.descriptor,
      turn: answered.reportsTurns && params.prompt !== '' ? 1 : null,
    };
  };

  const startSpawn = async (
    params: SpawnParams,
    id: SessionID,
    requireInReach: () => void,
  ): Promise<DaemonAnswer<'session.spawn'>> => {
    const source = params.workspace;
    let warnings: readonly string[] = [];

    const materialize: SpawnMaterializer | null =
      source === null
        ? null
        : async (host, targetIdentity) => {
            const prepared = await materializeSpawnWorkspace({
              params,
              id,
              source,
              host,
              targetIdentity,
            });

            if (prepared.kind !== 'ready') {
              return null;
            }

            warnings = prepared.warnings;

            return prepared;
          };

    const repo = await readSpawnRepo(params, source);
    const spawned = await startSpawnedSession(params, id, { materialize, repo }, requireInReach);

    return {
      session: spawned.descriptor,
      ...(warnings.length === 0 ? {} : { warnings }),
      ...(spawned.turn === null ? {} : { turn: spawned.turn }),
    };
  };

  return {
    spawnSession: (plan, keyed, access) => {
      const startInReach = (params: SpawnParams, id: SessionID) =>
        startSpawn(params, id, () => {
          if (
            access !== null &&
            params.parent !== null &&
            !isTreeInReach(manager.sessions, params.parent, access)
          ) {
            throw new AtcError('no_such_session', `no session '${params.parent}'`);
          }
        });

      if (keyed === null) {
        return startInReach(plan(), mintSessionID());
      }

      const effectRef = mintSessionID();

      return ledger.run({
        operation: 'session.spawn',
        keyed,
        effectRef,
        start: () => startInReach(plan(), effectRef),
        settle: () => manager.writeFleet(),
        replay: (record) => replay.loadReplay(record, access),
        findEffectTarget: () => {
          const session = manager.sessions.find((x) => x.id === effectRef);

          return session === undefined
            ? null
            : { target: session.target, targetIdentity: session.targetIdentity };
        },
      });
    },

    resolveSpawnParent: (id) => {
      const owner = manager.sessions.find((x) => x.id === id);

      if (owner === undefined) {
        return 'missing';
      }

      return owner.parent ?? owner.id;
    },

    resolveSpawnTarget: (requested) => {
      const target = requested ?? deps.defaults.defaultTarget;
      const refusal = manager.findExecutionRefusal({ target, targetIdentity: null }, 'spawn');

      if (refusal !== null) {
        throw refusal;
      }

      if (target === null) {
        throw new Error('a spawn without a target passed its checks');
      }

      return target;
    },

    requireWorkspaceTarget: (target) => {
      manager.requireExecution({ target, targetIdentity: null }, 'transfer');
      manager.requireExecution({ target, targetIdentity: null }, 'run');
    },

    buildDefaultWorkspaceDir: (target, source) =>
      buildDefaultWorkspaceDir(source, {
        root: workspaceRoots?.targetRoots.get(target) ?? workspaceRoots?.root ?? null,
        remote: manager.requireExecution({ target, targetIdentity: null }, 'run').provider.remote,
        home: homeDir ?? resolveHomeDir(),
      }),

    requireAgentTarget: (agent, target) => {
      manager.requireAgentTarget(agent, target);
    },

    requirePluginDirs: (target, configured, requested) => {
      const home = homeDir ?? resolveHomeDir();
      const expanded = requested.map((directory) => normalizePluginDir(directory, home));
      const dirs = [...configured, ...expanded];

      if (dirs.length > 0) {
        const provider = manager.requireExecution(
          { target, targetIdentity: null },
          'spawn',
        ).provider;

        requirePluginDirsOnTarget(dirs, target, provider.remote);
      }

      return expanded;
    },

    requireSkills: (skills) => {
      const home = homeDir ?? resolveHomeDir();
      const expanded = skills.map((directory) => normalizePluginDir(directory, home));

      const problem =
        expanded.map((skill) => readSkillFolderProblem(skill)).find((found) => found !== null) ??
        null;

      if (problem !== null) {
        throw new AtcError('bad_args', problem);
      }

      return expanded;
    },
  };
}
