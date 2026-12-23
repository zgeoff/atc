import { truncateToBytes } from '@atc/core';
import { buildHostFiles } from '@atc/plugin-api';
import type { ExecutionProvider, HookPlan, HostFiles, SessionHost } from '@atc/plugin-api';
import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import type { FleetEntryUpdate, StateStore } from '@atc/store';
import type { AgentSessionID, SessionID } from '@atcx/contract';
import { match } from 'ts-pattern';
import { isLogBindable } from '../auth/is-log-bindable';
import type { SessionFleetWriter } from '../fleet/create-session-fleet-writer';
import { applySessionState } from './apply-session-state';
import type { SessionRegistry } from './create-session-registry';
import type { Session } from './session';
import type { SessionCallbacks } from './session-callbacks';
import { updateMessageOwner } from './update-message-owner';
import { updateRecordIdentity } from './update-record-identity';

interface SessionHookApplierDeps {
  readonly registry: Pick<
    SessionRegistry,
    | 'sessions'
    | 'watchedIDs'
    | 'findSessionAdapter'
    | 'findProvider'
    | 'findExecutionRefusal'
    | 'requireExecution'
  >;
  readonly fleet: Pick<SessionFleetWriter, 'emitChange' | 'tryWriteFleet' | 'tryUpdateFleetEntry'>;
  readonly store: Pick<StateStore, 'readAgentSessionHolders' | 'updateMessageOwner'>;
  readonly callbacks: Pick<SessionCallbacks, 'background' | 'onEvent' | 'findRecords' | 'log'>;
}

interface LogReport {
  readonly agentSessionID: AgentSessionID;

  // Where the report says the conversation came from: one that began empty, or one that existed
  // before. Unknown when the report doesn't say.
  readonly origin: 'new' | 'existing' | 'unknown';
}

export interface SessionHookApplier {
  readonly applyHook: (hookEvent: HookEvent, previous?: unknown) => HookPlan | null;

  // A headless turn's own stream reports its agent session as a hook does.
  readonly takeReportedLogSession: (id: SessionID, report: LogReport) => void;
}

export function createSessionHookApplier(deps: SessionHookApplierDeps): SessionHookApplier {
  const registry = deps.registry;
  const fleet = deps.fleet;
  const callbacks = deps.callbacks;

  const refreshName = async (session: Session, source: string) => {
    const adapter = registry.findSessionAdapter(session);

    if (adapter === null) {
      return;
    }

    const provider = registry.findProvider(session);

    if (provider?.remote === true && registry.findExecutionRefusal(session, 'run') !== null) {
      return;
    }

    const update = await adapter.loadName(
      source,
      session.namedBy,
      buildSessionHost(session, provider),
    );

    if (update === null || update.name === '' || update.name === session.name) {
      return;
    }

    session.name = update.name;

    if (update.namedBy !== undefined) {
      session.namedBy = update.namedBy;
    }

    callbacks.background.run('fleet-write event=failed', () => fleet.tryWriteFleet(session.id));

    callbacks.background.run('session-record event=unwritten', () =>
      updateRecordIdentity({ registry, callbacks }, session),
    );

    callbacks.onEvent('renamed', session);
    fleet.emitChange();
  };

  // An agent whose session id atc does not choose, which includes every headless run, reports it in
  // a hook or in a headless turn's stream. Its first report alone may fix the session whose logs atc reads, and only when no
  // other session holds that id. The mark that the report was taken outlives a restart.
  const isLogSessionOpen = (session: Session): boolean =>
    session.logAgentSessionID === undefined &&
    session.logReportTaken !== true &&
    (session.mode === 'headless' || registry.findSessionAdapter(session)?.takesSessionID !== true);

  const probeHeldByAnother = async (
    session: Session,
    agentSessionID: AgentSessionID,
  ): Promise<boolean> => {
    const isHeldLive = registry.sessions.some(
      (other) =>
        other.id !== session.id &&
        (other.agentSessionID === agentSessionID || other.logAgentSessionID === agentSessionID),
    );

    if (isHeldLive) {
      return true;
    }

    const holders = await deps.store.readAgentSessionHolders(agentSessionID);

    return holders.some((holder) => holder.sessionID !== session.id);
  };

  const takeLogSession = async (session: Session, agentSessionID: AgentSessionID) => {
    session.logReportTaken = true;

    // The mark is saved before the check, so a daemon that stops during the check keeps it.
    const savedMark = fleet.tryUpdateFleetEntry(session.id, { logReportTaken: true });
    let isHeld = true;

    try {
      isHeld = await probeHeldByAnother(session, agentSessionID);
    } catch (error) {
      callbacks.log(
        `session ${session.id} could not check agent session ${agentSessionID}: ${String(error)}`,
      );
    }

    // Another session may have taken the id while the store answered, and nothing between this check
    // and the assignment below waits.
    const isTakenMeanwhile = registry.sessions.some(
      (other) => other.id !== session.id && other.logAgentSessionID === agentSessionID,
    );

    if (isHeld || isTakenMeanwhile || session.logAgentSessionID !== undefined) {
      callbacks.log(
        `session ${session.id} first reported agent session ${agentSessionID}, which another session holds; atc reads no log for it`,
      );

      await savedMark;

      return;
    }

    session.logAgentSessionID = agentSessionID;

    await savedMark;

    await fleet.tryUpdateFleetEntry(session.id, { logAgentSessionID: agentSessionID });
  };

  const takeLogReport = (session: Session, report: LogReport): void => {
    if (!isLogSessionOpen(session)) {
      return;
    }

    const isBindable = isLogBindable(registry.sessions, session, {
      agentSessionID: report.agentSessionID,
      isNew: report.origin === 'new',
    });

    if (isBindable) {
      callbacks.background.run('log-session event=untaken', () =>
        takeLogSession(session, report.agentSessionID),
      );

      return;
    }

    // A later report can still say that this conversation began here.
    if (report.origin === 'unknown') {
      return;
    }

    session.logReportTaken = true;

    callbacks.log(
      `session ${session.id} first reported agent session ${report.agentSessionID}, which it did not start; atc reads no log for it`,
    );

    callbacks.background.run('log-session event=untaken', () =>
      fleet.tryUpdateFleetEntry(session.id, { logReportTaken: true }),
    );
  };

  // A conversation on another host never resumes on this one, so sessions on different hosts
  // must not share an agent session id.
  const claimRemoteAgentSession = async (
    session: Session,
    agentSessionID: AgentSessionID,
  ): Promise<void> => {
    let isHeldElsewhere = true;

    try {
      const holders = await deps.store.readAgentSessionHolders(agentSessionID);

      isHeldElsewhere =
        holders.some(
          (holder) => holder.sessionID !== session.id && holder.hostKey !== session.hostKey,
        ) ||
        registry.sessions.some(
          (other) =>
            other.id !== session.id &&
            other.hostKey !== session.hostKey &&
            other.agentSessionID === agentSessionID,
        );
    } catch (error) {
      callbacks.log(
        `session ${session.id} could not check agent session ${agentSessionID}: ${String(error)}`,
      );
    }

    if (session.agentSessionID === agentSessionID) {
      return;
    }

    if (isHeldElsewhere) {
      callbacks.log(
        `session ${session.id} reported agent session ${agentSessionID}, which a session on another host holds; the report keeps its own`,
      );

      return;
    }

    const previous = session.agentSessionID;

    session.agentSessionID = agentSessionID;

    callbacks.background.run(`message-owner event=unrecorded session=${session.id}`, () =>
      updateMessageOwner(deps.store, registry.sessions, {
        session: session.id,
        previous,
        next: agentSessionID,
      }),
    );

    callbacks.background.run('fleet-write event=failed', () => fleet.tryWriteFleet(session.id));
    callbacks.onEvent('state', session);
    fleet.emitChange();
  };

  const writeFleetThenRow = async (
    session: Session,
    rowUpdate: FleetEntryUpdate,
  ): Promise<void> => {
    await fleet.tryWriteFleet(session.id);
    await fleet.tryUpdateFleetEntry(session.id, rowUpdate);
  };

  const applyAdapterEvent = (session: Session, ev: Readonly<AdapterEvent>): void => {
    // A headless session has no terminal, so its hooks alone set its state. The lifecycle reports
    // of a terminal that is gone must not touch it.
    if (session.mode === 'headless' && ['started', 'ended', 'heartbeat'].includes(ev.kind)) {
      return;
    }

    const isWatched = registry.watchedIDs.has(session.id);

    // A session that reports its own status takes its state from the reports. Its hooks still
    // carry the agent session id, the name, the result and the detail.
    const isReporting = session.isStatusReporting === true;
    let dirty = false;
    let persist = false;
    const rowUpdate: { result?: string; transcriptPath?: string } = {};

    if (ev.transcriptSource !== undefined) {
      session.transcriptSource = ev.transcriptSource;

      if (session.transcriptPath !== ev.transcriptSource) {
        session.transcriptPath = ev.transcriptSource;
        rowUpdate.transcriptPath = ev.transcriptSource;

        callbacks.background.run('session-record event=unwritten', () =>
          updateRecordIdentity({ registry, callbacks }, session),
        );
      }
    }

    const reportedID = ev.agentSessionID;

    if (reportedID !== undefined) {
      takeLogReport(session, { agentSessionID: reportedID, origin: pickReportOrigin(ev) });
    }

    if (reportedID !== undefined && session.agentSessionID !== reportedID) {
      if (registry.findProvider(session)?.remote === true) {
        callbacks.background.run('agent-session event=unclaimed', () =>
          claimRemoteAgentSession(session, reportedID),
        );
      } else {
        session.agentSessionID = reportedID;
        persist = true;
        dirty = true;
      }
    }

    if (ev.detail !== undefined && session.lastDetail !== ev.detail) {
      session.lastDetail = ev.detail;
      dirty = true;
    }

    const nameSource = ev.nameSource;

    if (nameSource !== undefined) {
      callbacks.background.run('session-name event=unread', () => refreshName(session, nameSource));
    }

    const changed = match(ev.kind)
      .with('started', () => {
        // Clearing or resuming inside a live terminal ends the old agent session and starts a new one
        // in the same process.
        if (session.lastMsg === 'adopting…') {
          session.lastMsg = 'adopted';

          return true;
        }

        if (session.lastMsg === 'session ended' && session.pty !== null) {
          session.lastMsg = 'started';

          return true;
        }

        return false;
      })
      .with('blocked', () => {
        if (isReporting) {
          return false;
        }

        applySessionState(session, 'blocked', ev.blocked?.kind);

        session.lastMsg = ev.message ?? 'needs input';

        return true;
      })
      .with('error', () => {
        if (isReporting) {
          return false;
        }

        applySessionState(session, 'error');

        session.lastMsg = ev.message ?? 'turn failed';

        return true;
      })
      .with('done', () => {
        if (isReporting) {
          if (ev.result === undefined) {
            return false;
          }

          session.result = truncateToBytes(ev.result, 16_384);
          rowUpdate.result = session.result;

          return true;
        }

        // A turn that ends under the owner's eyes leaves nothing unseen.
        const state = isWatched ? 'idle' : 'done';

        applySessionState(session, state);

        session.lastMsg = 'turn done';

        if (ev.result !== undefined) {
          session.result = truncateToBytes(ev.result, 16_384);
          rowUpdate.result = session.result;
        }

        return true;
      })
      .with('working', () => {
        if (isReporting) {
          return false;
        }

        applySessionState(session, 'working');

        session.lastMsg = ev.message ?? 'working';

        return true;
      })

      // A live terminal can report an end without dying — resuming claude
      // closes the superseded session while its process stays interactive.
      // Exited is reserved for a gone terminal; onExit owns that transition.
      .with('ended', () => {
        // A live terminal that reports keeps the message of its last report.
        if (isReporting && session.pty !== null) {
          return false;
        }

        // A kill already says why the session stopped, and its agent reports the end only after.
        if (session.pty === null && session.desired === 'stop') {
          return false;
        }

        if (session.pty === null) {
          applySessionState(session, 'exited');
        }

        session.lastMsg = 'session ended';

        return true;
      })

      // A heartbeat sets no state. An idle one shows the agent's prompt, so it ends a wait that the
      // owner dismissed, and only that.
      .with('heartbeat', () => {
        if (isReporting || ev.idle !== true || session.state !== 'blocked') {
          return false;
        }

        applySessionState(session, 'idle');

        session.lastMsg = 'waiting for a prompt';

        return true;
      })
      .exhaustive();

    dirty ||= changed;

    // A full fleet write replaces the row of every listed session, so use it only when the agent
    // session id changed. The row update follows it, so the write cannot drop it.
    if (persist) {
      callbacks.background.run('fleet-write event=failed', () =>
        writeFleetThenRow(session, rowUpdate),
      );
    } else {
      callbacks.background.run('fleet-write event=failed', () =>
        fleet.tryUpdateFleetEntry(session.id, rowUpdate),
      );
    }

    if (dirty) {
      callbacks.onEvent('state', session);
      fleet.emitChange();
    }
  };

  return {
    applyHook: (hookEvent, previous) => {
      const session = registry.sessions.find((x) => x.id === hookEvent.atcId);

      if (!session) {
        return null;
      }

      const adapter = registry.findSessionAdapter(session);

      if (adapter === null) {
        return null;
      }

      const plan = adapter.planHookEvents(
        hookEvent,
        previous,
        buildSessionHost(session, registry.findProvider(session)),
      );

      for (const ev of plan.events) {
        applyAdapterEvent(session, ev);
      }

      return plan;
    },

    takeReportedLogSession: (id, report) => {
      const session = registry.sessions.find((x) => x.id === id);

      if (session !== undefined) {
        takeLogReport(session, report);
      }
    },
  };
}

const UNREACHABLE_HOST_FILES: HostFiles = {
  readMatchingLines: () => Promise.resolve(null),
  readDirectory: () => Promise.resolve(null),
};

function buildSessionHost(session: Session, provider: ExecutionProvider | null): SessionHost {
  return {
    files:
      provider === null
        ? UNREACHABLE_HOST_FILES
        : buildHostFiles(provider.runCommand, session.hostKey),
    agentHome: session.agentHome ?? null,
  };
}

function pickReportOrigin(ev: Readonly<AdapterEvent>): LogReport['origin'] {
  if (ev.kind !== 'started') {
    return 'unknown';
  }

  return ev.isNewConversation === true ? 'new' : 'existing';
}
