import type { AgentID } from '@atc/core';
import type { HarnessHandle } from '@atc/plugin-api';
import type { SessionState } from '@atc/protocol';
import type {
  AgentSessionID,
  GrantScope,
  JsonSchema,
  PermissionMode,
  SessionID,
  SessionLifecycle,
  SessionWorkspace,
  TurnUsage,
} from '@atcx/contract';
import type { StatusRecord } from './types';

export interface Session {
  id: SessionID;
  name: string;
  cwd: string;
  mode: 'pty' | 'headless';

  pty: HarnessHandle | null;

  // A headless session's turn holds the session from its start to its process's exit, so an agent
  // process runs only while this is true. Always false for a terminal session.
  turnRunning: boolean;
  state: SessionState;

  // what the session waits for while it is blocked; unset when the cause is unknown
  kind?: 'permission' | 'question' | 'auth';
  progress?: number;

  // the records the agent reported under its own, with an id; unset while it holds none
  statusRecords?: readonly StatusRecord[];

  // True once the agent has sent a valid status report. From then on the reports set the state,
  // and the hooks and the screen leave it alone.
  isStatusReporting?: boolean;
  lastMsg: string;
  lastDetail?: string;
  agentSessionID?: AgentSessionID;

  // The agent session whose logs a full read or an export takes: the id atc launched, resumed or
  // bridged, or for an agent whose id atc does not choose, the first id a hook reported. Nothing
  // changes it once set, and a session without one has no logs that atc reads yet.
  logAgentSessionID?: AgentSessionID;

  // Set once atc took the first report of an agent whose id it does not choose, so no later report,
  // even after a restart, sets the log session.
  logReportTaken?: true;
  agent: AgentID;
  transcriptSource?: string;
  pinned: boolean;

  lastAttachedAt: number;

  // Equals the session directory when that directory is outside any repository.
  repoRoot: string;

  // who last named this session: the agent's own rename beats everything, a
  // user-typed spawn name beats auto-summaries.
  namedBy: 'user' | 'auto' | 'agent';
  createdAt: number;

  // A sub-session never owns another, so nesting is one level deep.
  parent: SessionID | null;

  spawner: SessionID | null;

  // The principal whose request spawned the session; unset for a spawn by the owner or by a session.
  spawnerPrincipal?: string;

  atcAccess?: readonly GrantScope[];

  prompt?: string;

  result?: string;

  transcriptPath?: string;

  model?: string;
  effort?: string;

  pluginDirs?: readonly string[];

  // The session's skill folders on the daemon's machine and its permission mode, after the
  // spawn's values took the place of its agent's.
  skills?: readonly string[];
  permissionMode?: PermissionMode;

  target: string;
  targetIdentity: string;

  workspace?: SessionWorkspace;

  withheldEnv: readonly string[];

  desired: SessionLifecycle['desired'];
  vm: SessionLifecycle['vm'];
  attachment: SessionLifecycle['attachment'];

  suspended: boolean;

  // A restore never starts an ended session again: its agent exited with code 0, its row was saved as
  // exited, or it has no agent session to resume. A session whose agent crashed or whose target was
  // missing isn't ended.
  ended?: true;

  // Set when the agent crashed right after a restore started it. The next restore leaves it down.
  crashed?: true;

  // When a restore started the session's running agent; unset for any other start.
  restoredAtMs?: number;

  // The session whose host the harness runs on: its own id, or its
  // parent's when the parent runs on the same target, so one host serves a
  // top-level session and the sub-sessions beside it.
  hostKey: SessionID;

  bridgeEpoch: number;

  // The runtime auth revision the session's latest harness launched under;
  // absent for a harness that takes no credential from the VM host's broker.
  authRevision?: number;

  agentHome?: string | undefined;

  trustedRoot?: string;

  // The code and message of the refusal that ended the last restore attempt at a terminal.
  // It applies only while the session's listed message still equals this message.
  restoreRefusal?: { readonly code: string; readonly message: string };

  // The state a restored session takes when its revive reattaches to an agent the host kept
  // running. A revive that starts a new agent leaves the session done.
  reattachedState?: 'working' | 'blocked' | 'done' | 'error';

  // The number of the session's latest turn; unset before its first.
  lastTurn?: number;

  // The first turn of the ones since an eject stored its handoff prompt, until any turn starts. The
  // agent got none of those prompts, so they don't make the session prompted.
  unrunTurnsFrom?: number;

  // Set on a session spawned headless or ejected to headless, which a restore brings back headless
  // with no terminal. A restored session waits as headless before its revive, so the mode alone
  // can't tell.
  keptHeadless?: true;

  // The options each headless turn of the session runs under.
  outputSchema?: JsonSchema;
  tools?: readonly string[];

  // The usage totals of the session's previous result, which its next resumed turn subtracts.
  priorTotals?: TurnUsage;
}
