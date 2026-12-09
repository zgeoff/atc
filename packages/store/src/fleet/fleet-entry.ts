import type { AgentID } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import type {
  AgentSessionID,
  DaemonID,
  GrantScope,
  SessionID,
  SessionWorkspace,
  TurnUsage,
} from '@atcx/contract';

export interface FleetEntry {
  readonly sessionID: SessionID;
  readonly name: string;
  readonly cwd: string;

  readonly agentSessionID?: AgentSessionID;
  readonly agent: AgentID;
  readonly pinned?: boolean;
  readonly lastAttachedAt?: number;
  readonly exited?: boolean;

  readonly parent?: SessionID;

  readonly prompt?: string;

  readonly result?: string;

  readonly transcriptPath?: string;

  readonly model?: string;
  readonly effort?: string;

  readonly pluginDirs?: readonly string[];

  readonly target?: string;

  readonly targetIdentity?: string;

  readonly workspace?: SessionWorkspace;

  readonly withheldEnv?: readonly string[];

  readonly desired?: 'sleep' | 'stop';

  readonly hostKey?: SessionID;

  readonly authRevision?: number;

  readonly agentHome?: string;

  readonly suspended?: true;

  readonly atcAccess?: readonly GrantScope[];

  readonly spawner?: SessionID;

  // The principal that spawned the session; absent for a session the owner spawned, and for one
  // that an older daemon recorded.
  readonly spawnerPrincipal?: string;

  // The agent session whose logs a full read or an export takes, which atc chose when it launched
  // the session; absent when atc knows none.
  readonly logAgentSessionID?: AgentSessionID;

  // Set once atc took the session's first log report, whether it took the id or refused it.
  readonly logReportTaken?: true;

  readonly trustedRoot?: string;

  // Set while the session's headless turn has no end, so a restore ends it as lost.
  readonly turnOpen?: true;

  readonly priorTotals?: TurnUsage;
}

export interface FleetStore {
  readonly daemonID: DaemonID;
  readonly loadFleet: () => Promise<FleetEntry[]>;
  readonly writeFleet: (
    entries: readonly FleetEntry[],
    removed?: readonly SessionID[],
  ) => Promise<void>;
  readonly updateFleetEntry: (sessionID: SessionID, fields: FleetEntryUpdate) => Promise<void>;

  // Records a headless turn's start or end event and its turn fields in one transaction, so a
  // crash keeps both or neither. A row another daemon owns keeps its fields; the event still lands.
  readonly recordTurnEvent: (
    hookEvent: HookEvent,
    ev: Readonly<AdapterEvent>,
    at: number,
    turn: TurnRecord,
  ) => Promise<void>;

  readonly readAgentSessionHolders: (
    agentSessionID: AgentSessionID,
  ) => Promise<AgentSessionHolder[]>;
}

export interface TurnRecord {
  readonly turnOpen: boolean;
  readonly priorTotals?: TurnUsage;
}

export interface AgentSessionHolder {
  readonly sessionID: SessionID;
  readonly hostKey: SessionID;
}

export interface FleetEntryUpdate {
  readonly result?: string;
  readonly transcriptPath?: string;
  readonly logAgentSessionID?: AgentSessionID;
  readonly logReportTaken?: true;
}
