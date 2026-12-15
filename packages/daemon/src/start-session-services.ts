import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { InvalidGitTransports, TargetConfigError, WorkspaceCleanupConfig } from '@atc/config';
import { parseRestoreBootTimeoutMs } from '@atc/config';
import type { CurrentTurns } from '@atc/plugin-api';
import type { EventMsg } from '@atc/protocol/wire';
import type { StateStore } from '@atc/store';
import type { SessionID } from '@atcx/contract';
import { resolveHomeDir } from '@atcx/contract/light';
import type { Clock } from '@zgeoff/std';
import { createRuntimeAuthBinder } from './auth/create-runtime-auth-binder';
import type { RuntimeAuthBinder } from './auth/create-runtime-auth-binder';
import { tryReconcileAuthBindings } from './auth/try-reconcile-auth-bindings';
import type { ExecutionTarget } from './fleet/build-execution-targets';
import { createFleetRestorer } from './fleet/create-fleet-restorer';
import type { FleetRestorer } from './fleet/create-fleet-restorer';
import { createConfirmTokens } from './sessions/create-confirm-tokens';
import { createForgetCleanup } from './sessions/create-forget-cleanup';
import { createHookIntake } from './sessions/create-hook-intake';
import type { HookIntake } from './sessions/create-hook-intake';
import { createLogExports } from './sessions/create-log-exports';
import type { LogExports } from './sessions/create-log-exports';
import { createMessageBridges } from './sessions/create-message-bridges';
import type { MessageBridges } from './sessions/create-message-bridges';
import { createMessageService } from './sessions/create-message-service';
import type { MessageService } from './sessions/create-message-service';
import { createPublishedRecords } from './sessions/create-published-records';
import type { PublishedRecords } from './sessions/create-published-records';
import { createScreenDetection } from './sessions/create-screen-detection';
import type { ScreenDetection } from './sessions/create-screen-detection';
import { createSessionForgetter } from './sessions/create-session-forgetter';
import type { SessionForgetter } from './sessions/create-session-forgetter';
import { createSessionHandoff } from './sessions/create-session-handoff';
import type { SessionHandoff } from './sessions/create-session-handoff';
import { createSessionInput } from './sessions/create-session-input';
import type { SessionInput } from './sessions/create-session-input';
import { createSessionLogs } from './sessions/create-session-logs';
import type { SessionLogs } from './sessions/create-session-logs';
import type { SessionManager } from './sessions/create-session-manager';
import { createSessionOutput } from './sessions/create-session-output';
import type { SessionOutput } from './sessions/create-session-output';
import { createSessionReads } from './sessions/create-session-reads';
import type { SessionReads } from './sessions/create-session-reads';
import type { SessionRuntime } from './sessions/create-session-runtime';
import { createSessionStatus } from './sessions/create-session-status';
import { createSessionSubmits } from './sessions/create-session-submits';
import type { SessionSubmits } from './sessions/create-session-submits';
import { createSessionTurns } from './sessions/create-session-turns';
import type { SessionTurns } from './sessions/create-session-turns';
import { createSpawnService } from './sessions/create-spawn-service';
import type { SpawnService } from './sessions/create-spawn-service';
import type { TapRegistry } from './sessions/create-tap-registry';
import { createWorkspacePruner } from './sessions/create-workspace-pruner';
import type { WorkspacePruner } from './sessions/create-workspace-pruner';
import type { HookScope } from './sessions/make-hook-runner';
import { MENU_TIMING } from './sessions/menu-terminal';
import { readDirBytes } from './sessions/read-dir-bytes';
import { readSubdirNames } from './sessions/read-subdir-names';
import { startBridgeRevival } from './sessions/start-bridge-revival';
import type { BridgeRevival } from './sessions/start-bridge-revival';
import { startHeadlessTurn } from './sessions/start-headless-turn';
import { startHookServer } from './sessions/start-hook-server';
import type { RouteConnection } from './sessions/start-hook-server';
import { createSpawnCatalog } from './sources/create-spawn-catalog';
import type { SpawnCatalog } from './sources/create-spawn-catalog';
import type { EventSignal } from './transport/create-event-signal';
import { createEventTrail } from './transport/create-event-trail';
import type { EventTrail } from './transport/create-event-trail';
import { createIdempotencyLedger } from './transport/create-idempotency-ledger';
import type { IdempotencyLedger } from './transport/create-idempotency-ledger';
import type { DaemonOptions, LiveDefaults, TapClient } from './types';

export interface SessionServicesDeps {
  readonly opts: DaemonOptions;
  readonly manager: SessionManager;
  readonly store: StateStore;
  readonly clock: Pick<Clock, 'now' | 'schedule'>;
  readonly stateDir: string;
  readonly targets: readonly ExecutionTarget[];
  readonly targetsByID: ReadonlyMap<string, ExecutionTarget>;
  readonly targetErrors: readonly TargetConfigError[];
  readonly gitTransports: readonly string[] | InvalidGitTransports;
  readonly defaults: LiveDefaults;
  readonly taps: TapRegistry<TapClient>;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;
  readonly eventSignal: EventSignal;
  readonly emitEvent: (event: EventMsg, scope?: HookScope | null) => void;
  readonly findHookScope: (sessionID: SessionID) => HookScope | null;
  readonly endedProcesses: ReadonlySet<SessionID>;

  readonly isStopped: () => boolean;
}

export interface SessionServices {
  readonly records: PublishedRecords;
  readonly authBinder: RuntimeAuthBinder;
  readonly ledger: IdempotencyLedger;
  readonly messages: MessageService;
  readonly hooks: HookIntake;
  readonly bridges: MessageBridges;
  readonly trail: EventTrail;
  readonly detection: ScreenDetection;
  readonly output: SessionOutput;
  readonly input: SessionInput;
  readonly submits: SessionSubmits;
  readonly handoff: SessionHandoff;
  readonly reads: SessionReads;
  readonly logs: SessionLogs;
  readonly logExports: LogExports;
  readonly reporter: ReturnType<typeof startHookServer>;
  readonly routeStoreConnection: RouteConnection;
  readonly revival: BridgeRevival;
  readonly spawns: SpawnService;
  readonly forgetter: SessionForgetter;
  readonly pruner: WorkspacePruner;
  readonly catalog: SpawnCatalog;
  readonly restorer: FleetRestorer;
  readonly turns: SessionTurns;

  readonly reconcileAuthBindings: () => Promise<boolean>;
}

const TAP_GRACE_MS = 15_000;
const FORGET_CONFIRM_MS = 60_000;
const LOCAL_PRINCIPAL = 'local';

export function startSessionServices(deps: SessionServicesDeps): SessionServices {
  const opts = deps.opts;
  const manager = deps.manager;
  const store = deps.store;
  const clock = deps.clock;
  const stateDir = deps.stateDir;
  const targets = deps.targets;
  const targetsByID = deps.targetsByID;
  const targetErrors = deps.targetErrors;
  const gitTransports = deps.gitTransports;

  // with no list in the config, a spawn may name no credential
  const gitCredentials = opts.gitCredentials ?? new Map();
  const taps = deps.taps;
  const findRuntime = deps.findRuntime;
  const eventSignal = deps.eventSignal;
  const emitEvent = deps.emitEvent;
  const findHookScope = deps.findHookScope;
  const endedProcesses = deps.endedProcesses;
  const isStopped = deps.isStopped;

  const records = createPublishedRecords({
    store,
    daemonID: store.daemonID,
    localDir: join(stateDir, 'records'),
    ghBin: opts.ghBin ?? 'gh',
    now: () => clock.now(),
  });

  manager.records = records;

  const authBinder = createRuntimeAuthBinder(store, opts.legacyBrokerPlaceholders, () =>
    clock.now(),
  );

  manager.authBinder = authBinder;

  const ledger = createIdempotencyLedger(
    store,
    LOCAL_PRINCIPAL,
    (line) => {
      manager.log(line);
    },
    clock,
  );

  const messages = createMessageService({
    manager,
    store,
    clock,
    ledger,
    taps,
    findRuntime,
    eventSignal,
    emitEvent,
    findHookScope,
    isProcessEnded: (sessionID) => endedProcesses.has(sessionID),
    tapGraceMs: opts.tapGraceMs ?? TAP_GRACE_MS,
  });

  const status = createSessionStatus({ manager, findRuntime });

  const hooks = createHookIntake({
    manager,
    store,
    clock,
    messages,
    taps,
    findRuntime,
    eventSignal,
    emitEvent,
    findHookScope,
    updateBridgeThread: (sessionID, agentSessionID) => {
      bridges.updateThread(sessionID, agentSessionID);
    },
    applyTerminalEvent: (sessionID, ev) => {
      turns.applyTerminalEvent(sessionID, ev);
    },
    onAgentStarted: (sessionID) => {
      const held = revival.watchAgentStart(sessionID);

      detection.applyAgentStart(sessionID);
      status.reapply(sessionID);

      return held;
    },
    ...(opts.onNoteIgnored === undefined ? {} : { onNoteIgnored: opts.onNoteIgnored }),
    ...(opts.onLastUsedUnchanged === undefined
      ? {}
      : { onLastUsedUnchanged: opts.onLastUsedUnchanged }),
  });

  const bridges = createMessageBridges({
    manager,
    store,
    clock,
    messages,
    taps,
    applyNote: (hookEvent) => hooks.applyNote(hookEvent),
    stateDir,
  });

  const revival = startBridgeRevival({
    manager,
    taps,
    clock,
    isProcessEnded: (sessionID) => endedProcesses.has(sessionID),
    applyNote: (hookEvent) => hooks.applyNote(hookEvent),
  });

  const trail = createEventTrail({ manager, store, clock, eventSignal });

  const detection = createScreenDetection({
    manager,
    clock,
    findRuntime,
    recordNeedsInput: hooks.recordScreenNeedsInput,
    reapplyStatus: (sessionID) => {
      status.reapply(sessionID);
    },
    onDetectSkipped: opts.onDetectSkipped,
  });

  const output = createSessionOutput({
    manager,
    clock,
    findRuntime,
    emitEvent,
    findHookScope,
    scheduleDetect: (sessionID) => {
      detection.scheduleDetect(sessionID);
    },
    readStatus: (session, data) => {
      status.writeStatusReplies(session, data);
    },
  });

  const turns = createSessionTurns({
    manager,
    store,
    findRuntime,
    startTurn: (sessionID, number, prompt, onEnded) =>
      startHeadlessTurn({
        manager,
        findRuntime,
        sessionID,
        number,
        prompt,
        recordTurnEvent: (turnSessionID, ev, turn) => {
          hooks.recordTurnEvent(turnSessionID, ev, turn);
        },
        reporterSocket: opts.reporterSocketPath,
        stateDir,
        onEnded,
      }),
    recordTurn: (sessionID, ev, turn) => {
      hooks.recordTurnEvent(sessionID, ev, turn);
    },
  });

  const input = createSessionInput({
    manager,
    clock,
    findRuntime,
    turns,
    menuTiming: opts.menuTiming ?? MENU_TIMING,
  });

  const submits = createSessionSubmits({ input, store, ledger });

  const handoff = createSessionHandoff({
    manager,
    findRuntime,
    ejectSettleMs: opts.ejectSettleMs ?? 4000,
    scheduleEjectSettle: opts.scheduleEjectSettle ?? clock.schedule,
    queueTurn: (sessionID, prompt) => {
      turns.queueTurn(sessionID, prompt);
    },
    endOpenTurns: (sessionID, end) => {
      turns.endOpenTurns(sessionID, end);
    },
    scheduleResize: (sessionID) => {
      output.scheduleResize(sessionID);
    },
  });

  const reads = createSessionReads({ manager, store, records });

  // A cursor that a call makes is signed with this secret, so another daemon's cursor, and one
  // from before a restart, is refused.
  const logSecret = crypto.getRandomValues(new Uint8Array(32));

  const logExports = createLogExports({
    directory: join(stateDir, 'exports'),
    clock,
    secret: logSecret,
  });

  const logs = createSessionLogs({
    manager,
    exports: logExports,
    secret: logSecret,
    log: (line) => {
      manager.log(line);
    },
  });

  const sessionStores = opts.sessionStores ?? [];

  const currentTurns: CurrentTurns = {
    isCurrent: (sessionID, turn, token) => {
      const current = findRuntime(sessionID)?.currentTurn ?? null;

      return current !== null && current.number === turn && current.token === token;
    },
  };

  // The reporter socket and each guest's session bridge both hand a store's hello to its store.
  const routeStoreConnection: RouteConnection = (firstLine, relay) =>
    sessionStores.some((sessionStore) =>
      sessionStore.openConnection(firstLine, relay, currentTurns),
    );

  const reporter = startHookServer(
    (hookEvent) => {
      void hooks.applyHookEvent(hookEvent);
    },
    opts.reporterSocketPath,
    routeStoreConnection,
  );

  const spawns = createSpawnService({
    manager,
    store,
    clock,
    ledger,
    findRuntime,
    turns,
    gitTransports,
    gitCredentials,
    defaults: deps.defaults,
    ...(opts.workspaceRoots === undefined ? {} : { workspaceRoots: opts.workspaceRoots }),
    ...(opts.homeDir === undefined ? {} : { homeDir: opts.homeDir }),
  });

  const cleanupSettings: WorkspaceCleanupConfig = opts.workspaceCleanup ?? {
    enabled: true,
    check: 'unpushed',
  };

  const forgetter = createSessionForgetter({
    manager,
    findRuntime,
    tokens: createConfirmTokens({
      now: opts.forgetClock ?? (() => clock.now()),
      lifetimeMs: opts.forgetConfirmMs ?? FORGET_CONFIRM_MS,
    }),
    cleanup: createForgetCleanup({
      manager,
      store,
      stateDir,
      removeDir,
      sessionStores,
      settings: cleanupSettings,
    }),
  });

  const pruner = createWorkspacePruner({
    manager,
    store,
    targets: targets.map((target) => target.id),
    workspaceRoots: opts.workspaceRoots ?? { root: null, targetRoots: new Map() },
    homeDir: opts.homeDir ?? resolveHomeDir(),
    stateDir,
    readSubdirNames,
    readDirBytes,
    removeDir,
    settings: cleanupSettings,
  });

  const catalog = createSpawnCatalog({
    manager,
    store,
    build: opts.build,
    targets,
    defaults: deps.defaults,
    targetErrors,
    sources: opts.sources ?? [],
    gitTransports,
    gitCredentials,
  });

  const restorer = createFleetRestorer({
    manager,
    store,
    clock,
    findRuntime,
    recordTurnEvent: (turnSessionID, ev, turn) => {
      hooks.recordTurnEvent(turnSessionID, ev, turn);
    },
    capMs: opts.restoreBootTimeoutMs ?? parseRestoreBootTimeoutMs(process.env),
    retryDelaysMs: opts.restoreRetryDelaysMs,
    isStopped,
    onRestoreSettled: opts.onRestoreSettled,
    onRestoreSkipped: opts.onRestoreSkipped,
  });

  return {
    records,
    authBinder,
    reconcileAuthBindings: () =>
      tryReconcileAuthBindings(authBinder, store, targetsByID, manager.log),
    ledger,
    messages,
    hooks,
    bridges,
    trail,
    detection,
    output,
    input,
    submits,
    handoff,
    reads,
    logs,
    logExports,
    reporter,
    routeStoreConnection,
    revival,
    spawns,
    forgetter,
    pruner,
    catalog,
    restorer,
    turns,
  };
}

function removeDir(directory: string): Promise<void> {
  return rm(directory, { recursive: true, force: true });
}
