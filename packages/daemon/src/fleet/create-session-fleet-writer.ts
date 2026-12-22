import { renameSync, rmSync, writeFileSync } from 'node:fs';
import type { FleetEntry, FleetEntryUpdate, FleetStore } from '@atc/store';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import type { SessionRegistry } from '../sessions/create-session-registry';
import type { SessionCallbacks } from '../sessions/session-callbacks';
import { toDaemonError } from '../sessions/to-daemon-error';

export interface SessionFleetWriter {
  readonly statusPath: string;

  readonly emitChange: () => void;

  // the statusline command injected into sessions reads this file; it is written beside
  // its place and renamed over it, so a reader that opens it mid-write still sees the
  // whole previous file, never a truncated or empty one
  readonly writeStatus: () => void;

  readonly writeFleet: () => Promise<void>;

  // A rejected write that no caller awaits is an unhandled rejection, which ends the daemon
  // process.
  readonly tryWriteFleet: (sessionID: SessionID) => Promise<boolean>;

  readonly tryUpdateFleetEntry: (id: SessionID, fields: FleetEntryUpdate) => Promise<boolean>;
}

interface SessionFleetWriterDeps {
  readonly registry: Pick<
    SessionRegistry,
    'sessions' | 'removedIDs' | 'countStates' | 'sortSessions'
  >;
  readonly store: FleetStore;
  readonly statusPath: string;
  readonly callbacks: Pick<SessionCallbacks, 'onChange' | 'log' | 'findRecords'>;
}

export function createSessionFleetWriter(deps: SessionFleetWriterDeps): SessionFleetWriter {
  const registry = deps.registry;
  const store = deps.store;
  const statusPath = deps.statusPath;
  const callbacks = deps.callbacks;

  const writeStatus = (): void => {
    const counts = registry.countStates();
    const urgent = registry.sortSessions().find((session) => session.state === 'blocked');
    const tmpPath = `${statusPath}.${process.pid}.tmp`;

    try {
      writeFileSync(tmpPath, JSON.stringify({ ...counts, urgent: urgent?.name ?? null }));
      renameSync(tmpPath, statusPath);
    } catch {
      try {
        rmSync(tmpPath, { force: true });
      } catch {}
    }
  };

  const writeFleet = async (): Promise<void> => {
    const fleet: FleetEntry[] = [];

    for (const session of registry.sessions) {
      const live =
        session.pty !== null || (session.mode === 'headless' && session.state !== 'exited');

      // A session that lost its agent without a stop, a sleep or a clean exit stays restorable,
      // unless a restore already tried to start it again.
      const exited =
        !live &&
        (session.desired !== 'run' ||
          session.suspended ||
          session.ended === true ||
          session.crashed === true);

      fleet.push({
        sessionID: session.id,
        name: session.name,
        ...(session.namedBy === 'auto' ? {} : { namedBy: session.namedBy }),
        cwd: session.cwd,
        ...(session.agentSessionID === undefined ? {} : { agentSessionID: session.agentSessionID }),
        agent: session.agent,
        ...(session.pinned ? { pinned: true } : {}),
        lastAttachedAt: session.lastAttachedAt,
        ...(exited ? { exited: true } : {}),
        ...(session.crashed === true ? { crashed: true as const } : {}),
        ...(session.parent === null ? {} : { parent: session.parent }),
        ...(session.prompt === undefined ? {} : { prompt: session.prompt }),
        ...(session.result === undefined ? {} : { result: session.result }),
        ...(session.transcriptPath === undefined ? {} : { transcriptPath: session.transcriptPath }),
        ...(session.model === undefined ? {} : { model: session.model }),
        ...(session.effort === undefined ? {} : { effort: session.effort }),
        ...(session.pluginDirs === undefined ? {} : { pluginDirs: session.pluginDirs }),
        target: session.target,
        targetIdentity: session.targetIdentity,
        ...(session.desired === 'run' ? {} : { desired: session.desired }),
        ...(session.hostKey === session.id ? {} : { hostKey: session.hostKey }),
        ...(session.authRevision === undefined ? {} : { authRevision: session.authRevision }),
        ...(session.agentHome === undefined ? {} : { agentHome: session.agentHome }),
        ...(!live && session.suspended ? { suspended: true } : {}),
        ...(session.atcAccess === undefined ? {} : { atcAccess: session.atcAccess }),
        ...(session.spawner === null ? {} : { spawner: session.spawner }),
        ...(session.spawnerPrincipal === undefined
          ? {}
          : { spawnerPrincipal: session.spawnerPrincipal }),
        ...(session.logAgentSessionID === undefined
          ? {}
          : { logAgentSessionID: session.logAgentSessionID }),
        ...(session.logReportTaken === true ? { logReportTaken: true as const } : {}),
        ...(session.trustedRoot === undefined ? {} : { trustedRoot: session.trustedRoot }),
        ...(session.priorTotals === undefined ? {} : { priorTotals: session.priorTotals }),
        ...(session.keptHeadless === true ? { mode: 'headless' as const } : {}),
        ...(session.outputSchema === undefined ? {} : { outputSchema: session.outputSchema }),
        ...(session.tools === undefined ? {} : { tools: session.tools }),
        ...(session.skills === undefined ? {} : { skills: session.skills }),
        ...(session.permissionMode === undefined ? {} : { permissionMode: session.permissionMode }),
      });
    }

    const removed = [...registry.removedIDs];

    try {
      await store.writeFleet(fleet, removed);
    } catch (error) {
      throw toDaemonError(error);
    }

    for (const id of removed) {
      registry.removedIDs.delete(id);

      await callbacks.findRecords()?.remove(id);
    }
  };

  const logStoreFailure = (sessionID: SessionID, error: unknown): void => {
    if (error instanceof AtcError && error.code === 'stale_epoch') {
      return;
    }

    const code = error instanceof AtcError ? error.code : 'internal';
    const message = error instanceof Error ? error.message : String(error);

    callbacks.log(`atc fleet write for session ${sessionID} failed (${code}): ${message}`);
  };

  return {
    statusPath,

    emitChange: () => {
      writeStatus();

      callbacks.onChange();
    },

    writeStatus,

    writeFleet,

    tryWriteFleet: async (sessionID) => {
      try {
        await writeFleet();
      } catch (error) {
        logStoreFailure(sessionID, error);

        return false;
      }

      return true;
    },

    tryUpdateFleetEntry: async (id, fields) => {
      try {
        await store.updateFleetEntry(id, fields);
      } catch (error) {
        logStoreFailure(id, toDaemonError(error));

        return false;
      }

      return true;
    },
  };
}
