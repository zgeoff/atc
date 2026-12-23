import { createStepTimer } from '@atc/core';
import type { HarnessHandle, HarnessStart } from '@atc/plugin-api';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { ignoreRejection } from '@zgeoff/std';
import type { AuthSetup } from '../auth/create-auth-setup';
import { findHostRepo } from '../auth/find-host-repo';
import type { HarnessAuthSetup, HarnessPlan } from '../auth/types';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { applySessionState } from './apply-session-state';
import { buildHarnessEnv } from './build-harness-env';
import { buildRecordSubject } from './build-record-subject';
import type { HarnessFates } from './create-harness-fates';
import type { SessionHarnesses } from './create-session-harnesses';
import type { SessionRegistry } from './create-session-registry';
import type { SpawnRollback } from './create-spawn-rollback';
import { pickAdoptedAgentHome } from './pick-adopted-agent-home';
import { requirePluginDirsOnTarget } from './require-plugin-dirs-on-target';
import type { Session } from './session';
import type { SessionCallbacks } from './session-callbacks';
import { startReviveHarness } from './start-revive-harness';
import type { AdoptOptions, HarnessLaunch } from './types';

interface SessionAdopterDeps {
  readonly registry: Pick<
    SessionRegistry,
    | 'sessions'
    | 'unrestored'
    | 'findAdapter'
    | 'pinAdapter'
    | 'requireExecution'
    | 'hasHostLifecycle'
  >;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange' | 'tryWriteFleet'>;
  readonly harnesses: Pick<
    SessionHarnesses,
    | 'attachHarness'
    | 'isHostIdle'
    | 'trySuspendIdleHost'
    | 'mintBridgeBinding'
    | 'updateLaunchRevision'
    | 'waitForAuthStart'
    | 'withHostReadying'
  >;
  readonly rollback: Pick<
    SpawnRollback,
    'rollingBack' | 'unconfirmedKills' | 'probeRollbackSettled' | 'killHarness'
  >;
  readonly auth: Pick<AuthSetup, 'buildBrokerSpec' | 'resolveHarnessAuth' | 'setupHarnessOnHost'>;

  readonly fates?: Pick<HarnessFates, 'readFates'>;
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
}

interface HarnessRestart {
  readonly session: Session;
  stopped: boolean;
  readonly settled: Promise<void>;
}

export interface SessionAdopter {
  readonly stopRestart: (id: SessionID) => Promise<boolean>;

  readonly adoptTerminal: (
    id: SessionID,
    cols: number,
    rows: number,
    options?: AdoptOptions,
  ) => Promise<Session | null>;
}

export function createSessionAdopter(deps: SessionAdopterDeps): SessionAdopter {
  const adopting = new Set<SessionID>();

  // How many stops each session took. An adopt gives up once the count moves past what it began with.
  const stopCounts = new WeakMap<Session, number>();
  const restarts = new Map<SessionID, HarnessRestart>();

  const registry = deps.registry;
  const fleet = deps.fleet;
  const harnesses = deps.harnesses;
  const rollback = deps.rollback;
  const auth = deps.auth;
  const fates = deps.fates;
  const callbacks = deps.callbacks;

  const probeHarnessRestartable = async (
    session: Session,
    pty: HarnessHandle,
  ): Promise<boolean> => {
    if (session.pty === pty) {
      return true;
    }

    if (session.pty !== null) {
      return false;
    }

    const exited = await pty.waitForExit(0);

    return (
      exited &&
      session.pty === null &&
      session.desired === 'run' &&
      !session.suspended &&
      !adopting.has(session.id) &&
      registry.sessions.includes(session)
    );
  };

  const restartHarnessOnHost = async (
    session: Session,
    outdated: HarnessHandle,
    launch: HarnessLaunch,
    canProceed: () => boolean,
  ): Promise<HarnessHandle> => {
    // Clearing the session's terminal before the kill makes the old harness's exit handler skip the
    // session, so the exit does not mark it stopped.
    session.pty = null;

    const settled = Promise.withResolvers<void>();
    const restart: HarnessRestart = { session, stopped: false, settled: settled.promise };

    restarts.set(session.id, restart);

    let exited = false;

    try {
      exited = await rollback.killHarness(session.id, outdated);

      if (
        exited &&
        !restart.stopped &&
        canProceed() &&
        session.pty === null &&
        registry.sessions.includes(session) &&
        !rollback.rollingBack.has(session.id)
      ) {
        return startReviveHarness(deps, session, launch);
      }
    } finally {
      // A restore after a daemon restart revives any session the fleet does not show as stopped, so
      // every path that starts no harness must write that state before the adopt answers.
      try {
        if (session.pty === null) {
          applySessionState(session, 'exited');

          session.lastMsg = 'killed';
          session.desired = 'stop';

          callbacks.onEvent('state', session);

          await fleet.tryWriteFleet(session.id);

          fleet.emitChange();
        }
      } finally {
        restarts.delete(session.id);
        settled.resolve();
      }
    }

    if (!exited) {
      throw new AtcError(
        'session_dead',
        `session ${session.id} still runs a harness from an older auth revision that did not exit after its kill; adopt it again once that process is gone`,
        { session: session.id },
      );
    }

    throw new AtcError('no_such_session', `session ${session.id} changed during its restart`, {
      session: session.id,
    });
  };

  const restartOutdatedHarness = async (
    session: Session,
    outdated: HarnessHandle,
    launch: HarnessLaunch,
    canProceed: () => boolean,
  ): Promise<HarnessHandle> => {
    adopting.add(session.id);

    try {
      return await harnesses.withHostReadying(session.hostKey, () =>
        restartHarnessOnHost(session, outdated, launch, canProceed),
      );
    } finally {
      adopting.delete(session.id);
    }
  };

  const adoptTerminal = async (
    id: SessionID,
    cols: number,
    rows: number,
    options: AdoptOptions = {},
  ): Promise<Session | null> => {
    const canProceed = options.canProceed ?? (() => true);
    const session = registry.sessions.find((x) => x.id === id);

    if (
      !session ||
      session.pty !== null ||
      session.agentSessionID === undefined ||
      adopting.has(id)
    ) {
      return null;
    }

    const stopCount = stopCounts.get(session);
    const isStopped = () => stopCounts.get(session) !== stopCount;

    // Only a harness that sleeps inside its host restarts when it launched
    // under an older revision: one that runs, such as a harness a restore
    // finds after a daemon restart, may be inside a turn a restart ends.
    const wasAsleep = session.suspended;

    const settled = await rollback.probeRollbackSettled(id);

    if (!settled || !canProceed() || isStopped()) {
      return null;
    }

    const adapter = registry.findAdapter(session.agent);

    if (adapter === null) {
      return null;
    }

    const provider = registry.requireExecution(session, 'spawn').provider;

    // the config's folders may have changed since the spawn, so a revive
    // checks them again rather than starting the session without them
    requirePluginDirsOnTarget(
      [...(adapter.profile?.pluginDirs ?? []), ...(session.pluginDirs ?? [])],
      session.target,
      provider.remote,
    );

    const harnessAuth = auth.resolveHarnessAuth(
      adapter,
      provider,
      session.target,
      findHostRepo(registry.sessions, session),
    );

    const timer = createStepTimer(callbacks.now);

    const authSetup: HarnessAuthSetup | null =
      harnessAuth === null
        ? null
        : { ...harnessAuth, mode: 'verify', targetIdentity: session.targetIdentity };

    adopting.add(id);

    let plan: HarnessPlan;
    let recordPath: string | null;
    const resume = session.agentSessionID;

    // Only a session atc holds no prompt for may start over, so one whose transcript was lost
    // still fails with the agent's own error.
    const isUnprompted =
      session.logAgentSessionID === resume &&
      session.prompt === undefined &&
      (session.lastTurn === undefined || session.lastTurn === session.unrunHandoffTurn);

    // The record is placed again while the host still counts as readying,
    // so a host that lost its copy, such as one that booted cold, has it
    // back before the harness starts.
    try {
      const setup = await harnesses.withHostReadying(session.hostKey, async () => {
        const planned = await auth.setupHarnessOnHost({
          adapter,
          provider,
          id: session.id,
          hostKey: session.hostKey,
          target: session.target,
          spawnOptions: {
            prompt: '',
            resume,
            ...(isUnprompted && adapter.takesSessionID === true ? { launchSessionID: resume } : {}),
            ...(session.model === undefined ? {} : { model: session.model }),
            ...(session.effort === undefined ? {} : { effort: session.effort }),
            ...(session.pluginDirs === undefined ? {} : { pluginDirs: session.pluginDirs }),
            ...(session.tools === undefined ? {} : { tools: session.tools }),
            ...(session.skills === undefined ? {} : { skills: session.skills }),
            ...(session.permissionMode === undefined
              ? {}
              : { permissionMode: session.permissionMode }),
            ...(session.atcAccess === undefined ? {} : { atcMCP: true }),
          },
          auth: authSetup,
          cwd: session.cwd,
          isNewHost: false,
          timer,
        });

        ignoreRejection(
          fates?.readFates({ hostKey: session.hostKey, except: session.id }),
          'readFates logs each host it cannot read',
        );

        const records = callbacks.findRecords();

        const path =
          records === null
            ? null
            : await timer.withStep('record', () =>
                records.restoreCopy(buildRecordSubject(session, provider)),
              );

        return { plan: planned.plan, recordPath: path };
      });

      plan = setup.plan;
      recordPath = setup.recordPath;
    } catch (error) {
      adopting.delete(id);
      throw error;
    }

    let launch: HarnessLaunch;
    let pty: HarnessHandle;
    let reattachedState: Session['reattachedState'];

    try {
      if (
        !canProceed() ||
        isStopped() ||
        session.pty !== null ||
        !registry.sessions.includes(session) ||
        rollback.rollingBack.has(id) ||
        rollback.unconfirmedKills.has(id)
      ) {
        return null;
      }

      if (!provider.remote) {
        const bridged = await callbacks.startMessageBridge({
          adapter,
          session: session.id,
          cwd: session.cwd,
          env: buildHarnessEnv(
            plan.env,
            {
              sessionID: session.id,
              socket: callbacks.getReporterSocketPath(),
              ...(recordPath === null ? {} : { sessionRecord: recordPath }),
            },
            { daemonEnv: process.env, withheldEnv: session.withheldEnv },
          ),
          withheldEnv: session.withheldEnv,
          options: {
            prompt: '',
            resume,
            ...(session.model === undefined ? {} : { model: session.model }),
            ...(session.effort === undefined ? {} : { effort: session.effort }),
            ...(session.pluginDirs === undefined ? {} : { pluginDirs: session.pluginDirs }),
            ...(session.tools === undefined ? {} : { tools: session.tools }),
            ...(session.skills === undefined ? {} : { skills: session.skills }),
            ...(session.permissionMode === undefined
              ? {}
              : { permissionMode: session.permissionMode }),
          },
        });

        if (
          !canProceed() ||
          isStopped() ||
          session.pty !== null ||
          !registry.sessions.includes(session) ||
          rollback.rollingBack.has(id) ||
          rollback.unconfirmedKills.has(id)
        ) {
          await callbacks.stopMessageBridge(session.id);

          return null;
        }

        plan = bridged === null ? plan : { ...plan, bin: bridged.bin, args: bridged.args };
      }

      launch = { provider, plan, recordPath, cols, rows, isRestore: options.isRestore === true };
      reattachedState = registry.unrestored.has(id) ? session.reattachedState : undefined;

      try {
        pty = startReviveHarness(deps, session, launch);
      } catch (error) {
        await callbacks.stopMessageBridge(session.id);

        throw error;
      }

      delete session.reattachedState;
    } finally {
      adopting.delete(id);

      if (
        isStopped() &&
        provider.capabilities.suspend &&
        harnesses.isHostIdle(session.hostKey, session.target)
      ) {
        await harnesses.trySuspendIdleHost(provider, session.hostKey, session.target);
      }
    }

    let start = await timer.withStep('harness-start', () =>
      harnessAuth?.kind === 'broker'
        ? harnesses.waitForAuthStart(session, provider, pty)
        : Promise.resolve(undefined),
    );

    const outdated =
      plan.admission !== null &&
      start?.created === false &&
      wasAsleep &&
      isLaunchOutdated(session, plan.admission.revision, plan.heldRevision);

    const restartable = outdated ? await probeHarnessRestartable(session, pty) : false;

    if (restartable) {
      pty = await restartOutdatedHarness(session, pty, launch, canProceed);

      start = await timer.withStep('harness-restart', () =>
        harnesses.waitForAuthStart(session, provider, pty),
      );
    }

    if (registry.sessions.includes(session)) {
      registry.pinAdapter(session, adapter);
    }

    const plannedHome = plan.agentHome;
    const startedPty = pty;

    const updateAgentHome = (harnessStart: HarnessStart | undefined): void => {
      const agentHome = pickAdoptedAgentHome(harnessStart, session.agentHome, plannedHome);

      if (session.pty !== startedPty || session.agentHome === agentHome) {
        return;
      }

      session.agentHome = agentHome;

      callbacks.background.run('fleet-write event=failed', () => fleet.tryWriteFleet(session.id));
    };

    // The revive lists the session done until the start shows whether the host kept the agent
    // running, and a hook the agent reports in between wins over the saved trail. An owner who
    // attaches in between moves done to idle, which still leaves the saved state to restore.
    const updateReattachedState = (harnessStart: HarnessStart | undefined): void => {
      // A process the host kept was not started by this restore.
      if (harnessStart?.created === false && session.pty === startedPty) {
        delete session.restoredAtMs;
      }

      if (
        reattachedState === undefined ||
        harnessStart?.created !== false ||
        session.pty !== startedPty ||
        (session.state !== 'done' && session.state !== 'idle') ||
        session.lastMsg !== 'revived' ||
        reattachedState === 'done'
      ) {
        return;
      }

      applySessionState(session, reattachedState);

      callbacks.onEvent('state', session);
      fleet.emitChange();
    };

    const followHarnessStart = async (): Promise<void> => {
      try {
        const harnessStart = await startedPty.waitForStart?.();

        updateAgentHome(harnessStart);
        updateReattachedState(harnessStart);
      } catch {
        // a harness that never starts runs no agent, so the home it would have used stays unread
      }
    };

    if (start === undefined && pty.waitForStart !== undefined) {
      ignoreRejection(
        followHarnessStart(),
        'a harness that never starts leaves the saved home and state as they are',
      );
    } else {
      updateAgentHome(start);
      updateReattachedState(start);
    }

    if (plan.admission !== null) {
      harnesses.updateLaunchRevision(
        session,
        plan.admission.revision,
        plan.heldRevision,
        start?.created ?? true,
      );
    }

    if (provider.remote) {
      callbacks.log(
        `atc: wake of session ${session.id} on target '${session.target}' took ${timer.formatSteps()}`,
      );
    }

    for (const asleep of registry.sessions) {
      if (
        asleep.hostKey === session.hostKey &&
        asleep.target === session.target &&
        asleep.suspended
      ) {
        await tryAdoptSibling(asleep, session, launch);
      }
    }

    return session;
  };

  const tryAdoptSibling = async (
    sibling: Session,
    session: Session,
    launch: Pick<HarnessLaunch, 'cols' | 'rows' | 'isRestore'>,
  ): Promise<void> => {
    try {
      await adoptTerminal(sibling.id, launch.cols, launch.rows, { isRestore: launch.isRestore });
    } catch (error) {
      callbacks.log(
        `atc could not revive session ${sibling.id} beside ${session.id} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  };

  return {
    stopRestart: async (id) => {
      const restart = restarts.get(id);
      const session = registry.sessions.find((x) => x.id === id);

      if (session !== undefined) {
        stopCounts.set(session, (stopCounts.get(session) ?? 0) + 1);
      }

      if (restart === undefined) {
        // A session that is down already has no stop left to record.
        return (
          adopting.has(id) &&
          session?.state === 'exited' &&
          (session.desired !== 'run' || session.suspended)
        );
      }

      if (!restart.stopped) {
        restart.stopped = true;
        restart.session.lastMsg = 'stopping';

        callbacks.onEvent('state', restart.session);
      }

      await restart.settled;

      return true;
    },

    adoptTerminal,
  };
}

function isLaunchOutdated(
  session: Session,
  revision: number,
  heldRevision: number | null,
): boolean {
  return (session.authRevision ?? heldRevision ?? revision) < revision;
}
