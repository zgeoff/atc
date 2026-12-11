import type { AgentID } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';
import type { HookEvent } from '@atc/protocol/session';
import type {
  AgentSessionID,
  FullTranscriptRow,
  JsonSchema,
  PermissionMode,
  SessionID,
  SpawnOptionSpec,
  TranscriptRow,
  TurnEnd,
  TurnFailure,
  TurnUsage,
} from '@atcx/contract';
import type { AtcError } from '@atcx/contract/light';
import type { AuthProfile } from './credentials/auth-profile';
import type { GatewayAuth } from './credentials/gateway-auth';
import type { HarnessRelay } from './execution/execution-provider';
import type { MessageBridge, MessageBridgeRequest } from './plugin/message-bridge';

export interface SpawnOptions {
  readonly prompt: string;

  readonly resume: boolean | AgentSessionID;

  // The agent session id atc picked for a fresh launch. An agent that takes it starts under it.
  readonly launchSessionID?: AgentSessionID;

  readonly model?: string;
  readonly effort?: string;

  readonly pluginDirs?: readonly string[];

  // The whole built-in tool inventory, in the harness's own tool names.
  readonly tools?: readonly string[];

  // The session's skill folders on the daemon's machine, the agent's own first; the adapter
  // ships them to the session's host.
  readonly skills?: readonly string[];

  // Absent leaves the mode to the harness's own config, such as a flag in the entry's args.
  readonly permissionMode?: PermissionMode;

  readonly atcMCP?: boolean;
}

export interface SpawnOverrides {
  readonly trustClonedWorkspace?: boolean;
  readonly model?: string;
  readonly effort?: string;
  readonly pluginDirs?: readonly string[];

  // The whole built-in tool inventory, in the harness's own tool names.
  readonly tools?: readonly string[];

  readonly skills?: readonly string[];
  readonly permissionMode?: PermissionMode;
}

export interface SpawnPlan {
  bin: string;
  args: string[];

  readonly env?: Readonly<Record<string, string>>;

  readonly scratch?: string;
}

export interface GuestPaths {
  readonly atc: string | null;

  readonly directory: string;

  readonly sessionEnv?: Readonly<Record<string, string>>;

  readonly auth?: {
    readonly revision: number;

    readonly env: Readonly<Record<string, string>>;
    readonly profileEnv: Readonly<Record<string, string>>;

    readonly telemetryHost?: string;

    readonly oauth?: Readonly<Record<string, GuestOAuthState>>;

    readonly routes?: Readonly<Record<string, string>>;
  };

  readonly signIn?: { readonly directory: string };
}

export interface GuestOAuthState {
  readonly status: 'pending' | 'ready' | 'needs_login';

  readonly idClaims: Readonly<Record<string, unknown>> | null;
}

export interface AuthSelection {
  readonly gateway: {
    readonly id: AgentID;
    readonly baseURL: string;
    readonly auth: GatewayAuth;
  };
  readonly profiles: ReadonlyMap<string, AuthProfile>;

  readonly brokerRequired: boolean;
}

export type GuestFile =
  | string
  | Uint8Array
  | { readonly content: Uint8Array; readonly mode: number };

export interface GuestSpawnPlan extends SpawnPlan {
  readonly files: Readonly<Record<string, GuestFile>>;

  readonly env?: Readonly<Record<string, string>>;
}

export interface ProjectSettingsCheck {
  readonly files: readonly string[];

  // Paths relative to that directory, each directory above it, and the main checkout
  // of its git worktree, because the agent reads these files at a repository's root.
  readonly rootFiles: readonly string[];

  readonly findRefusal: (path: string, content: string) => AtcError | null;
}

export interface NameUpdate {
  name: string;
  namedBy?: 'agent';
}

// Where a session's agent keeps its logs on the host the session runs on. atc finds the logs from
// the agent session id it launched, inside the folder this names, and never from a path that a hook
// or the guest reports.
export interface LogHomeRequest {
  readonly isRemote: boolean;

  // The home the session stored at its spawn. A spec may compare it with a folder atc made, and
  // never reads a log from it, since a remote host may have reported it.
  readonly agentHome: string | undefined;

  // The folder atc made for the session on a remote host.
  readonly guestSessionDirectory: string | null;
}

// The allow-list of one agent kind's log files. A file this spec does not name never reaches an
// archive or a full read.
export interface SessionLogSpec {
  // The agent's home: an absolute path, or null when the request does not say.
  readonly resolveHome: (request: LogHomeRequest) => string | null;

  // The folders under the home that may hold a session's main log, and how many levels below each a
  // main log sits.
  readonly searchFolders: readonly { readonly folder: string; readonly depth: number }[];

  // The glob that finds a session's main log by file name, and the check on each name it finds.
  readonly mainLogPattern: (agentSessionID: AgentSessionID) => string;
  readonly isMainLog: (fileName: string, agentSessionID: AgentSessionID) => boolean;

  // The folder, beside the main log, that holds the session's other logs, and how deep they sit.
  readonly findSiblingFolder: (mainLogName: string) => string | null;
  readonly siblingDepth: number;

  // Whether a file under the sibling folder is a log, by its name relative to that folder.
  readonly isSiblingLog: (relativeName: string) => boolean;

  // The conversation thread a log file holds, by its name relative to the main log's folder: 'main'
  // for the main log, a subagent's id for its log, and null for a file that is no conversation.
  readonly findThread: (relativeName: string, mainLogName: string) => string | null;

  readonly parseFullLine: (line: string, thread: string) => FullTranscriptRow | null;

  // The name, relative to the sibling folder, of the file that holds the full text of a tool result
  // whose log line keeps only a preview; null when the text names none. The name must pass
  // isSiblingLog, so a name the log reports reaches no other file.
  readonly findStoredOutput?: (resultText: string) => string | null;
}

export interface HostFiles {
  readonly readMatchingLines: (path: string, pattern: string) => Promise<readonly string[] | null>;

  // ls prints one name per line, so a name that holds a newline reads as two.
  readonly readDirectory: (path: string) => Promise<readonly string[] | null>;
}

export interface SessionHost {
  readonly files: HostFiles;
  readonly agentHome: string | null;
}

export interface AgentHomeLocation {
  readonly env: string;
  readonly folder: string;
}

type AttentionJudgment = 'blocked' | 'working';

interface ScreenDetector {
  readonly detectAttention: (screen: string) => AttentionJudgment | null;
  readonly untilAgentStart: boolean;
}

export interface ResumeCheck {
  readonly agentSessionID?: AgentSessionID;
  readonly transcriptSource?: string;
}

// One headless turn, as the daemon asks the adapter for it.
export interface TurnRequest {
  readonly session: SessionID;
  readonly turn: number;

  // Minted by the daemon for this turn alone; a session store serves a connection only while it is
  // the session's current one.
  readonly turnToken: string;

  // The session's previous turn's failure; null after a result, a done turn, or none.
  readonly previousFailure: TurnFailure | null;

  // The session bridge's path on the host the turn runs on.
  readonly bridgeSocket: string;

  readonly cwd: string;

  // The session's own folder on the turn's host. The daemon writes the plan's files into it, and
  // it stays the same for every turn of the session.
  readonly directory: string;

  // The session's guest layout and auth, as a guest spawn gets them, for a turn on a remote host.
  readonly guest?: GuestPaths;

  // The session reaches atc through the guest's atc MCP server, as its terminal launch would.
  readonly atcMCP?: boolean;

  readonly prompt: string;
  readonly resume?: AgentSessionID;

  // The schema the turn's structured output must match.
  readonly outputSchema?: JsonSchema;

  // The whole built-in tool inventory, in the harness's own tool names.
  readonly tools?: readonly string[];

  readonly model?: string;
  readonly effort?: string;
  readonly pluginDirs?: readonly string[];
  readonly skills?: readonly string[];
  readonly permissionMode?: PermissionMode;

  // The totals of the session's previous result. A resumed agent session reports totals that
  // cover every earlier turn, so the reader subtracts these to report the turn's own usage.
  readonly priorTotals?: TurnUsage;

  // The owner's agent home on the session's host, as atc read it at the spawn; absent on a host
  // where atc read none.
  readonly agentHome?: string;
}

// The command that runs one turn. The daemon writes files into the session's folder before the
// command starts, lays env over the harness environment it builds for the session, writes stdin
// whole and closes it.
export interface TurnPlan {
  readonly bin: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;

  // Keyed by the path relative to the session's folder.
  readonly files: GuestSpawnPlan['files'];
}

export type TurnReading =
  | { readonly kind: 'started'; readonly agentSessionID: AgentSessionID }
  | { readonly kind: 'output'; readonly text: string }

  // The agent session's conversation started again, so its running totals start from zero, even
  // when the turn ends with no end of its own.
  | { readonly kind: 'reset' }
  | {
      readonly kind: 'end';
      readonly end: TurnEnd;

      // The agent session's running totals after the turn, which the next turn's request carries
      // as its prior totals. A turn whose totals can't be trusted, such as a crashed run's zeroed
      // ones, reports none, and the prior totals stay.
      readonly totals?: TurnUsage;
    };

export interface TurnReader {
  // Returns nothing for a line that changes nothing, such as a line that is not the harness's.
  readonly readLine: (line: string) => readonly TurnReading[];

  // The end that the lines so far imply when the turn's process exits with no end of its own, such
  // as a usage limit that stopped the agent before it wrote a result.
  readonly readExit: () => TurnEnd | null;
}

export interface HeadlessCapability {
  readonly planTurn: (request: TurnRequest) => TurnPlan;

  // A reader per turn, since it keeps what the turn's earlier lines said.
  readonly createTurnReader: (request: TurnRequest) => TurnReader;

  // true when the turn's process reaches the daemon over the session bridge, as a pi host does for
  // its store.
  readonly usesBridge?: boolean;
}

// The turn the daemon runs for each session, which a session store checks on every call.
export interface CurrentTurns {
  readonly isCurrent: (session: SessionID, turn: number, token: string) => boolean;
}

// A store the daemon keeps on its own machine for each session that uses it, which a turn's
// process reaches over the session bridge. The app builds each one once and hands it to the daemon,
// so a config reload that rebuilds the adapters never opens a session's store twice.
export interface SessionStore {
  // Takes a bridge connection whose first line is this store's hello, and serves it; false for a
  // connection that sent another first line, which the daemon routes elsewhere.
  readonly openConnection: (firstLine: string, relay: HarnessRelay, turns: CurrentTurns) => boolean;

  // Closes the session's connections and its store, and deletes the store's folder; does nothing
  // for a session with no store.
  readonly removeStore: (session: SessionID) => Promise<void>;

  readonly close: () => Promise<void>;
}

export interface AgentProfile {
  readonly label: string;

  readonly kind: string;

  readonly bin: string;

  readonly models: Readonly<Record<string, string>> | null;

  readonly spawnOptions: SpawnOptionSpecs;

  readonly pluginDirs?: readonly string[];

  // The agent entry's own values, which a spawn's values replace, and the entry's skills, which
  // come before a spawn's.
  readonly defaults?: AgentDefaults;
}

export interface AgentDefaults {
  readonly model?: string;
  readonly effort?: string;
  readonly permissionMode?: PermissionMode;
  readonly skills?: readonly string[];
}

export interface SpawnOptionSpecs {
  readonly model: SpawnOptionSpec;
  readonly effort: SpawnOptionSpec;

  readonly pluginDirs?: SpawnOptionSpec;

  // Absent for a harness with no tool inventory, which refuses a spawn that sets tools.
  readonly tools?: SpawnOptionSpec;

  // Absent for a harness that reads no skills.
  readonly skills?: SpawnOptionSpec;

  // Its values list the modes the harness honours; absent for a harness with no modes.
  readonly permissionMode?: SpawnOptionSpec;
}

export interface TerminalInputModes {
  readonly bracketedPaste: boolean;
}

export interface ScreenMenu {
  readonly text: string;
  readonly options: readonly ScreenMenuOption[];

  // -1 keeps a menu with no cursor apart from a cursor on its first option: the daemon has no
  // row to walk to, so it presses an option's key.
  readonly highlighted: number;

  readonly scroll?: ScreenMenuScroll;
}

export interface ScreenMenuScroll {
  // whether a mark beside the rows shows options above them, and below. A
  // list hides its mark on the cursor's row, so both false means the list
  // fills its window with the cursor on a row that could hide a mark.
  readonly above: boolean;
  readonly below: boolean;
}

export interface ScreenMenuOption {
  readonly label: string;

  // The number the agent prints beside the option, when it prints one. The daemon numbers options
  // by their place in the list, so this stays what the screen shows.
  readonly printed?: number;

  readonly checked: boolean | null;

  // A menu with no cursor takes no arrow keys or Enter, so the key is the only way to pick.
  readonly key?: string;
}

export interface MenuKeys {
  readonly up: string;
  readonly down: string;
  readonly confirm: string;

  // null where the agent's Escape does something else, so the daemon refuses to dismiss the menu
  // and never presses a key that leaves it open.
  readonly cancel: string | null;
}

export type LineInputStep = string | { readonly pauseMs: number };

export interface HookPlan {
  readonly events: readonly AdapterEvent[];

  readonly next?: unknown;
}

export interface AgentAdapter {
  readonly id: AgentID;

  readonly hookAgent?: AgentID;

  // null for an adapter that runs no headless turn.
  readonly headless: HeadlessCapability | null;

  readonly screenDetector: ScreenDetector | null;

  readonly takesMessages: boolean;

  readonly takesAtcMCP?: boolean;

  // True when the agent starts under the session id that SpawnOptions.launchSessionID carries.
  readonly takesSessionID?: boolean;

  // True when the agent's hooks report where a turn in its terminal starts and ends: a 'working'
  // event for a typed prompt, then a 'done' or an 'error' event.
  readonly reportsTurns?: boolean;

  readonly startMessageBridge?: (request: MessageBridgeRequest) => Promise<MessageBridge>;

  readonly profile?: AgentProfile;

  // null for an adapter with no terminal, whose sessions run only headless turns.
  readonly planSpawn: ((opts: SpawnOptions, session?: SessionID) => SpawnPlan) | null;

  readonly planGuestSpawn?: (opts: SpawnOptions, guest: GuestPaths) => GuestSpawnPlan | null;

  readonly agentHomeLocation?: AgentHomeLocation;

  readonly planGuestBridgeFiles?: (
    atc: string,
    writtenAt: number,
  ) => Readonly<Record<string, string>>;

  readonly planGuestWorkspaceTrust?: (
    root: string,
    guestDirectory: string,
  ) => Readonly<Record<string, string>> | null;

  readonly trustLocalScratch?: (scratch: string) => Promise<void>;

  readonly updateLocalWorkspaceTrust?: (root: string) => Promise<() => Promise<void>>;

  readonly findAuthSelection?: () => AuthSelection | null;

  readonly findGuestEnvConflict?: (kind: 'broker' | 'routed' | 'stored-token') => string | null;

  readonly signInFile?: string;

  // Called without overrides to ask whether the entry can spawn at all, and with the spawn's
  // overrides, the entry's defaults merged in, before a spawn starts.
  readonly findSpawnRefusal?: (overrides?: SpawnOverrides) => AtcError | null;

  readonly planAuthCheck?: () => readonly string[];

  readonly planProjectSettingsCheck?: () => ProjectSettingsCheck;

  readonly planHookEvents: (hookEvent: HookEvent, previous: unknown, host: SessionHost) => HookPlan;
  readonly loadName: (
    source: string,
    namedBy: 'user' | 'auto' | 'agent',
    host: SessionHost,
  ) => Promise<NameUpdate | null>;
  readonly canResume: (session: ResumeCheck) => boolean;

  readonly planResumeCommand: (
    cwd: string,
    agentSessionID: AgentSessionID | undefined,
    pluginDirs: readonly string[],
  ) => string | null;

  readonly parseTranscriptLine?: (line: string) => TranscriptRow | null;

  readonly logFiles?: SessionLogSpec;

  // For an adapter whose transcript is a store the daemon holds, not log files on the host.
  readonly readTranscript?: (session: SessionID) => Promise<readonly FullTranscriptRow[]>;

  readonly planLineInput?: (text: string, modes: TerminalInputModes) => readonly LineInputStep[];

  readonly findMenu?: (screen: string, rows?: number) => ScreenMenu | null;

  // true where the agent reports blocked at every prompt it draws, so the daemon
  // reads a menu only while the session is blocked: a prompt quoted in the agent's output can match
  // the reader's text, but the agent never reports it.
  readonly promptsReportBlocked?: boolean;

  readonly menuKeys?: MenuKeys;
}

export interface TerminalAgentAdapter extends AgentAdapter {
  readonly planSpawn: NonNullable<AgentAdapter['planSpawn']>;
}
