import type { AgentID } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import type {
  AgentSessionID,
  DaemonID,
  GrantScope,
  JsonSchema,
  PermissionMode,
  SessionID,
  SessionWorkspace,
  Turn,
  TurnEnd,
  TurnUsage,
} from '@atcx/contract';

export interface FleetEntry {
  readonly sessionID: SessionID;
  readonly name: string;

  // Absent for an automatic name, and for a row that an older daemon wrote.
  readonly namedBy?: 'user' | 'agent';

  // Set on an exited session that crashed right after a restore started it.
  readonly crashed?: true;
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

  readonly priorTotals?: TurnUsage;

  // Set for a session that runs headless turns, so a restore brings it back with no terminal.
  readonly mode?: 'headless';

  readonly outputSchema?: JsonSchema;
  readonly tools?: readonly string[];
  readonly skills?: readonly string[];
  readonly permissionMode?: PermissionMode;

  // Read from the session's turns, which only the turn writes change: its highest turn number,
  // and the turns with no end, which a restore ends as lost.
  readonly lastTurn?: number;
  readonly openTurns?: readonly number[];
}

export interface FleetStore {
  readonly daemonID: DaemonID;
  readonly loadFleet: () => Promise<FleetEntry[]>;
  readonly writeFleet: (
    entries: readonly FleetEntry[],
    removed?: readonly SessionID[],
  ) => Promise<void>;
  readonly updateFleetEntry: (sessionID: SessionID, fields: FleetEntryUpdate) => Promise<void>;

  readonly readAgentSessionHolders: (
    agentSessionID: AgentSessionID,
  ) => Promise<AgentSessionHolder[]>;
}

export interface TurnStore {
  // Queues a turn with its number, prompt and the effect ref of the keyed submit that queued it, in
  // one write.
  readonly addTurn: (sessionID: SessionID, turn: NewTurn) => Promise<void>;

  // Records a turn's start or end, with its trail event when there is one, in one transaction, so
  // a crash keeps both or neither. An end also writes the turn.ended event and the prior totals,
  // and a turn that already ended gets no write. A session another daemon owns gets no write.
  readonly recordTurnEvent: (
    hookEvent: HookEvent,
    ev: Readonly<AdapterEvent> | null,
    at: number,
    turn: TurnRecord,
  ) => Promise<void>;

  // The turn the number names, or with null the latest; null when the session has no such turn.
  readonly readTurn: (sessionID: SessionID, number: number | null) => Promise<Turn | null>;

  readonly readTurnByEffect: (
    effectRef: string,
  ) => Promise<{ readonly sessionID: SessionID; readonly number: number } | null>;
}

export interface NewTurn {
  readonly number: number;
  readonly prompt: string;
  readonly effectRef?: string;
}

export type TurnRecord =
  | { readonly kind: 'started'; readonly number: number; readonly prompt: string }
  | {
      readonly kind: 'ended';
      readonly number: number;
      readonly end: TurnEnd;
      readonly priorTotals?: TurnUsage;
    };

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
