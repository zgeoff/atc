import { randomUUID } from 'node:crypto';
import type { AgentID } from '@atc/core';
import { createStepTimer } from '@atc/core';
import type { SpawnOverrides } from '@atc/plugin-api';
import { EffectRemainsError } from '@atc/plugin-api';
import type { DeclaredScope } from '@atc/protocol';
import type { AgentSessionID, GrantScope, JsonSchema, SessionID } from '@atcx/contract';
import { toAgentSessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection, pick } from '@zgeoff/std';
import type { AuthSetup } from '../auth/create-auth-setup';
import { findHostRepo } from '../auth/find-host-repo';
import { isLogBindable } from '../auth/is-log-bindable';
import { isSameHostRepo } from '../auth/is-same-host-repo';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { buildHarnessEnv } from './build-harness-env';
import type { HarnessFates } from './create-harness-fates';
import type { HostDirClaims } from './create-host-dir-claims';
import type { SessionHarnesses, SpawnReadied } from './create-session-harnesses';
import type { SessionRegistry } from './create-session-registry';
import type { SpawnRollback } from './create-spawn-rollback';
import { decideSpawnGrant } from './decide-spawn-grant';
import { mintSessionID } from './mint-session-id';
import { pickSpawnName } from './pick-spawn-name';
import { requireSpawnMode } from './require-spawn-mode';
import { resolveRepoRoot } from './resolve-repo-root';
import { runSpawnSteps } from './run-spawn-steps';
import type { SpawnStepRunner, SpawnSteps } from './run-spawn-steps';
import type { Session } from './session';
import type { SessionCallbacks } from './session-callbacks';
import { SESSION_OPTION_KEYS } from './session-option-keys';
import { setupSpawn } from './setup-spawn';
import type { SpawnMaterializer } from './spawn-materializer';
import type { SpawnRequest } from './spawn-request';

interface SessionSpawnerDeps {
  readonly registry: Pick<
    SessionRegistry,
    'sessions' | 'targets' | 'findAdapter' | 'pinAdapter' | 'requireExecution' | 'hasHostLifecycle'
  >;
  readonly fleet: Pick<SessionFleetWriter, 'tryWriteFleet' | 'writeStatus'>;
  readonly claims: Pick<
    HostDirClaims,
    | 'claimHostDir'
    | 'claimMachineDir'
    | 'claimPlainDir'
    | 'claimWorkspace'
    | 'releaseWorkspace'
    | 'removeClaimedDir'
    | 'resolveHostDir'
    | 'resolveHostHome'
  >;
  readonly harnesses: Pick<
    SessionHarnesses,
    | 'startingSpawns'
    | 'attachHarness'
    | 'mintBridgeBinding'
    | 'waitForAuthStart'
    | 'withHostReadying'
  >;
  readonly rollback: Pick<
    SpawnRollback,
    | 'destroyFailedSpawnHost'
    | 'removeListedSpawn'
    | 'removeLocalTrust'
    | 'removeSpawnWorkspace'
    | 'rollingBack'
    | 'shouldTakeHost'
  >;
  readonly auth: Pick<
    AuthSetup,
    | 'buildBrokerSpec'
    | 'requireAuthBinder'
    | 'requireProjectSettings'
    | 'requireSharedBinding'
    | 'resolveHarnessAuth'
    | 'setupHarnessOnHost'
  >;
  readonly callbacks: Pick<
    SessionCallbacks,
    | 'background'
    | 'onBoot'
    | 'onEvent'
    | 'onRelay'
    | 'log'
    | 'now'
    | 'getClock'
    | 'getReporterSocketPath'
    | 'findRecords'
    | 'startMessageBridge'
    | 'stopMessageBridge'
  >;

  readonly fates?: Pick<HarnessFates, 'readFates'>;

  readonly runSteps?: SpawnStepRunner;
}

export interface SpawnSessionOptions {
  readonly cwd: string;
  readonly name: string;
  readonly prompt: string;
  readonly cols: number;
  readonly rows: number;
  readonly resume?: boolean | AgentSessionID | undefined;
  readonly namedBy?: 'user' | 'auto' | undefined;
  readonly agent?: AgentID | undefined;
  readonly parent?: SessionID | null | undefined;
  readonly spawner?: SessionID | null | undefined;
  readonly spawnerPrincipal?: string | null | undefined;
  readonly atcAccess?: readonly GrantScope[] | null | undefined;
  readonly overrides?: SpawnOverrides | undefined;
  readonly id?: SessionID | undefined;
  readonly target?: string | undefined;
  readonly materialize?: SpawnMaterializer | null | undefined;

  // The workspace's GitHub repo as `owner/name`, or null when it has none. Left out when the spawn
  // names no workspace source, so a child on its parent's host takes the host's repo.
  readonly repo?: string | null | undefined;
  readonly requireInReach?: (() => void) | undefined;
  readonly autoDir?: boolean | undefined;
  readonly scope?: DeclaredScope | null | undefined;
  readonly answer?: ((session: Session) => void) | null | undefined;
  readonly mode?: 'pty' | 'headless' | undefined;
  readonly outputSchema?: JsonSchema | null | undefined;
}

export interface SessionSpawner {
  readonly spawn: (options: SpawnSessionOptions) => Promise<Session>;

  readonly spawning: ReadonlySet<SessionID>;
}

export function createSessionSpawner(deps: SessionSpawnerDeps): SessionSpawner {
  const registry = deps.registry;
  const fleet = deps.fleet;
  const claims = deps.claims;
  const harnesses = deps.harnesses;
  const rollback = deps.rollback;
  const authSetup = deps.auth;
  const callbacks = deps.callbacks;
  const fates = deps.fates;
  const runSteps = deps.runSteps ?? runSpawnSteps;

  const spawning = new Set<SessionID>();

  const runSpawn = async (steps: SpawnSteps, spawn: Readonly<SpawnRequest>): Promise<Session> => {
    const adapter = spawn.adapter;
    const provider = spawn.provider;
    const auth = spawn.auth;
    const id = spawn.id;
    const hostKey = spawn.hostKey;
    const target = spawn.target;
    const cwd = spawn.cwd;
    const timer = spawn.timer;
    const materialize = spawn.materialize;

    await steps.run(
      'claim',
      () => {
        if (hostKey !== id) {
          if (materialize === null) {
            claims.claimPlainDir(id, hostKey, target, cwd);
          } else if (!spawn.autoDir) {
            claims.claimWorkspace(id, hostKey, target, cwd);
          }
        } else if (materialize === null && !registry.hasHostLifecycle(target)) {
          claims.claimMachineDir(id, target, cwd, false);
        }
      },
      (_claimed, failure) => {
        if (!(failure instanceof EffectRemainsError)) {
          claims.releaseWorkspace(id);
        }
      },
    );

    const prepared = await harnesses.withHostReadying(hostKey, () =>
      setupSpawn(
        {
          registry,
          claims,
          rollback,
          auth: authSetup,
          callbacks,
        },
        steps,
        spawn,
      ),
    );

    if (hostKey !== id) {
      ignoreRejection(
        fates?.readFates({ hostKey, except: id }),
        'readFates logs each host it cannot read',
      );
    }

    const directory = spawn.autoDir && prepared.root !== null ? prepared.root : cwd;

    // Read the repository after the workspace exists, so a clone inside another work tree is its
    // own root.
    const repoRoot = provider.remote ? directory : resolveRepoRoot(directory);
    const materialized = prepared.materialized;
    const readied: SpawnReadied = { attemptID: prepared.setup.attemptID, root: prepared.root };
    const plan = prepared.setup.plan;
    const withheldEnv = materialized?.withheldEnv ?? [];

    const env = buildHarnessEnv(
      plan.env,
      {
        sessionID: id,
        socket: callbacks.getReporterSocketPath(),
        ...(prepared.recordPath === null ? {} : { sessionRecord: prepared.recordPath }),
      },
      { daemonEnv: provider.remote ? {} : process.env, withheldEnv },
    );

    await steps.run('reach', spawn.requireInReach);

    const bridged = await steps.run(
      'bridge',
      () =>
        provider.remote || spawn.mode === 'headless'
          ? null
          : callbacks.startMessageBridge({
              adapter,
              session: id,
              cwd: directory,
              env,
              withheldEnv,
              options: {
                prompt: spawn.prompt,
                resume: spawn.resume,
                ...(spawn.launchSessionID === null
                  ? {}
                  : { launchSessionID: spawn.launchSessionID }),
                ...spawn.overrides,
                ...(spawn.atcAccess === null ? {} : { atcMCP: true }),
              },
            }),
      () => callbacks.stopMessageBridge(id),
    );

    await steps.run('reach', spawn.requireInReach);

    const launch = bridged ?? { bin: plan.bin, args: plan.args };
    const resumedID = typeof spawn.resume === 'string' ? spawn.resume : undefined;

    // A bridge opens a new agent session when the one it was asked to resume is gone.
    const openedID = bridged?.agentSessionID ?? resumedID;

    // An agent that starts under the session id atc gives it keeps its logs under the id atc
    // launched or resumed. Any other agent gets its log session from its first hook report.
    const launchedID = typeof spawn.resume === 'string' ? spawn.resume : spawn.launchSessionID;
    const logSessionID = adapter.takesSessionID === true ? (launchedID ?? undefined) : undefined;

    // A picker launch copies the picked conversation into the launch id. Whoever names a
    // conversation chose the session's access with it, but nobody chose what a picker opens.
    const isLogBound =
      logSessionID !== undefined &&
      isLogBindable(
        registry.sessions,
        {
          ...spawn,
          targetIdentity: spawn.execution.identity,
          atcAccess: spawn.resume === true ? spawn.atcAccess : null,
        },
        { agentSessionID: logSessionID, isNew: spawn.resume === false },
      );

    const binding = harnesses.mintBridgeBinding(id, target, spawn.execution.identity, hostKey);
    let initialMsg = spawn.prompt;

    if (initialMsg === '') {
      initialMsg = spawn.resume === false ? 'started' : 'adopting…';
    }

    // The harness can emit output in the next microtask, and the daemon drops output until the session
    // has booted. List and boot the session in the same turn as the spawn.
    const session = steps.runNow(
      'harness',
      () => {
        // A headless session runs each turn as a process of its own, so it starts no terminal.
        const pty =
          spawn.mode === 'headless'
            ? null
            : provider.spawnHarness({
                session: id,
                host: hostKey,
                bin: launch.bin,
                args: launch.args,
                cwd: directory,
                env,
                withheldEnv,
                cols: spawn.cols,
                rows: spawn.rows,
                ...authSetup.buildBrokerSpec(hostKey, plan.admission),
                onRelay: (relay) => {
                  callbacks.onRelay(binding, relay);
                },
              });

        const registered: Session = {
          id,
          name: pickSpawnName(spawn, directory),
          cwd: directory,
          mode: spawn.mode,
          ...(spawn.mode === 'headless' ? { keptHeadless: true as const } : {}),
          pty,
          turnRunning: false,
          state: 'working',
          lastMsg: initialMsg,
          ...(openedID === undefined ? {} : { agentSessionID: openedID }),
          ...(isLogBound ? { logAgentSessionID: logSessionID } : {}),
          agent: spawn.agent,
          pinned: false,
          lastAttachedAt: callbacks.getClock().now(),
          repoRoot,
          namedBy: spawn.namedBy,
          createdAt: callbacks.getClock().now(),
          parent: spawn.parent,
          spawner: spawn.spawner,
          ...(spawn.spawnerPrincipal === null ? {} : { spawnerPrincipal: spawn.spawnerPrincipal }),
          ...(spawn.atcAccess === null ? {} : { atcAccess: spawn.atcAccess }),
          ...(spawn.prompt === '' ? {} : { prompt: spawn.prompt }),
          ...pick(spawn.overrides, SESSION_OPTION_KEYS),
          ...(spawn.outputSchema === null ? {} : { outputSchema: spawn.outputSchema }),
          target,
          targetIdentity: spawn.execution.identity,
          ...(materialized === null ? {} : { workspace: materialized.workspace }),
          withheldEnv,
          desired: 'run',

          // A headless session readied its host for its first turn, so a host with a lifecycle wakes.
          vm: spawn.mode === 'headless' && registry.hasHostLifecycle(target) ? 'awake' : 'none',
          attachment: 'local',
          suspended: false,
          hostKey,
          bridgeEpoch: binding.epoch,
          ...(plan.admission === null ? {} : { authRevision: plan.admission.revision }),
          ...(plan.agentHome === undefined ? {} : { agentHome: plan.agentHome }),
          ...(provider.remote && prepared.trustedRoot !== null
            ? { trustedRoot: prepared.trustedRoot }
            : {}),
        };

        if (pty !== null) {
          harnesses.attachHarness(registered, pty, registry.hasHostLifecycle(target));
        }

        registry.sessions.push(registered);
        registry.pinAdapter(registered, adapter);
        harnesses.startingSpawns.set(id, readied);

        return registered;
      },
      () => rollback.removeListedSpawn(id, readied.root),
    );

    steps.runNow('list', () => {
      claims.releaseWorkspace(id);
      callbacks.background.run('fleet-write event=failed', () => fleet.tryWriteFleet(session.id));
      fleet.writeStatus();
      callbacks.onEvent('added', session);

      if (session.pty !== null) {
        callbacks.onBoot(session, spawn.cols, spawn.rows);
      }
    });

    await steps.run('harness-start', () =>
      timer.withStep('harness-start', async () => {
        if (auth?.kind === 'broker' && hostKey === id) {
          await session.pty?.waitForStart?.();
        } else if (auth?.kind === 'broker' && session.pty !== null) {
          await harnesses.waitForAuthStart(session, provider, session.pty);
        }
      }),
    );

    const readyAttempt = prepared.setup.attemptID;

    if (readyAttempt !== null) {
      await steps.run('auth-ready', () =>
        timer.withStep('auth-ready', () =>
          authSetup.requireAuthBinder().updateReady(hostKey, readyAttempt),
        ),
      );
    }

    const answer = spawn.answer;

    if (answer !== null) {
      await steps.run('answer', () => {
        answer(session);
      });
    }

    harnesses.startingSpawns.delete(id);

    if (provider.remote) {
      callbacks.log(
        `atc: spawn of session ${id} on target '${target}' took ${timer.formatSteps()}`,
      );
    }

    return session;
  };

  return {
    spawn: async (options) => {
      const agent = options.agent ?? 'claude';
      const parent = options.parent ?? null;
      const overrides = options.overrides ?? {};
      const id = options.id ?? mintSessionID();
      const target = options.target ?? 'local';
      const materialize = options.materialize ?? null;
      const adapter = registry.findAdapter(agent);

      if (adapter === null) {
        throw new Error(`no adapter for agent '${agent}'`);
      }

      const execution = registry.requireExecution({ target, targetIdentity: null }, 'spawn');
      const provider = execution.provider;
      const timer = createStepTimer(callbacks.now);

      const trustClonedWorkspace =
        overrides.trustClonedWorkspace ??
        registry.targets.get(target)?.options['trustClonedWorkspace'] === true;

      const owner =
        parent === null ? undefined : registry.sessions.find((session) => session.id === parent);

      const hostOwner =
        owner !== undefined &&
        owner.target === target &&
        owner.targetIdentity === execution.identity &&
        registry.hasHostLifecycle(target)
          ? owner
          : undefined;

      const hostRepo = hostOwner === undefined ? null : findHostRepo(registry.sessions, hostOwner);
      const repo = options.repo === undefined ? hostRepo : options.repo;
      const auth = authSetup.resolveHarnessAuth(adapter, provider, target, repo);

      // A host's grants cover the repo of the session that readied it, so a child whose auth takes
      // the host's repo, or its owner, shares the host only when that part of its repo matches.
      const hostKey =
        hostOwner === undefined ||
        (auth?.kind === 'broker' && !isSameHostRepo(auth.binding.takesHostRepo, hostRepo, repo))
          ? id
          : hostOwner.hostKey;

      const isGuestTrust =
        provider.guestWorkspaceTrust === true &&
        provider.remote &&
        auth !== null &&
        adapter.planGuestWorkspaceTrust !== undefined;

      if (trustClonedWorkspace) {
        if (materialize === null) {
          throw new AtcError('bad_args', 'trustClonedWorkspace requires a workspace source');
        }

        const isLocalTrust =
          !provider.remote && auth === null && adapter.updateLocalWorkspaceTrust !== undefined;

        if (!isLocalTrust && !isGuestTrust) {
          throw new AtcError(
            'unsupported',
            'trustClonedWorkspace requires stock Claude on the local target, or stock Claude, a Claude gateway, or Codex signed in through the broker on a remote target that can trust a clone',
          );
        }
      }

      const parentTrustedRoot =
        isGuestTrust && materialize === null && hostKey !== id && owner?.trustedRoot === options.cwd
          ? options.cwd
          : null;

      const grant = decideSpawnGrant({
        requested: options.atcAccess,
        sessionID: id,
        agent,
        target,
        isRemote: provider.remote,
        takesAtcMCP: adapter.takesAtcMCP === true,
        hostKey,
        hostAccess: registry.sessions.find((x) => x.id === hostKey)?.atcAccess ?? [],
      });

      if (grant.kind === 'refused') {
        throw new AtcError(grant.code, grant.message);
      }

      const atcAccess = grant.atcAccess;

      if (hostKey !== id) {
        const heldBinding = auth?.kind === 'broker' ? auth.binding : null;

        await authSetup.requireSharedBinding(hostKey, heldBinding);
      }

      const refusal = adapter.findSpawnRefusal?.() ?? null;

      if (refusal !== null) {
        throw refusal;
      }

      const mode = options.mode ?? 'pty';

      requireSpawnMode(mode, agent, adapter, provider);

      spawning.add(id);

      try {
        return await runSteps(id, (steps) =>
          runSpawn(steps, {
            adapter,
            provider,
            execution,
            auth,
            id,
            hostKey,
            target,
            cwd: options.cwd,
            name: options.name,
            prompt: options.prompt,
            cols: options.cols,
            rows: options.rows,
            resume: options.resume ?? false,

            // A headless turn starts the agent without a session id, so the agent picks its own.
            launchSessionID:
              adapter.takesSessionID === true &&
              typeof options.resume !== 'string' &&
              mode !== 'headless'
                ? toAgentSessionID(randomUUID())
                : null,
            namedBy: options.namedBy ?? 'auto',
            agent,
            parent,
            spawner: options.spawner ?? null,
            spawnerPrincipal: options.spawnerPrincipal ?? null,
            atcAccess,
            overrides,
            materialize,
            requireInReach: options.requireInReach ?? (() => {}),
            autoDir: options.autoDir ?? false,
            scope: options.scope ?? null,
            trustClonedWorkspace,
            parentTrustedRoot,
            timer,
            answer: options.answer ?? null,
            mode,
            outputSchema: options.outputSchema ?? null,
          }),
        );
      } finally {
        rollback.rollingBack.delete(id);
        spawning.delete(id);
      }
    },

    spawning,
  };
}
