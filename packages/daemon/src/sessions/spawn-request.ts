import type { AgentID, StepTimer } from '@atc/core';
import type { AgentAdapter, ExecutionProvider, SpawnOverrides } from '@atc/plugin-api';
import type { DeclaredScope } from '@atc/protocol';
import type { AgentSessionID, GrantScope, JsonSchema, SessionID } from '@atcx/contract';
import type { AuthSetup } from '../auth/create-auth-setup';
import type { SessionRegistry } from './create-session-registry';
import type { Session } from './session';
import type { SpawnMaterializer } from './spawn-materializer';

export interface SpawnRequest {
  readonly adapter: AgentAdapter;
  readonly provider: ExecutionProvider;
  readonly execution: ReturnType<SessionRegistry['requireExecution']>;
  readonly auth: ReturnType<AuthSetup['resolveHarnessAuth']>;
  readonly id: SessionID;
  readonly hostKey: SessionID;
  readonly target: string;
  readonly cwd: string;
  readonly name: string;
  readonly prompt: string;
  readonly cols: number;
  readonly rows: number;
  readonly resume: boolean | AgentSessionID;

  // The agent session id atc picked for this launch, for an agent that takes one.
  readonly launchSessionID: AgentSessionID | null;

  readonly namedBy: 'user' | 'auto';
  readonly agent: AgentID;
  readonly parent: SessionID | null;
  readonly spawner: SessionID | null;
  readonly spawnerPrincipal: string | null;
  readonly atcAccess: readonly GrantScope[] | null;
  readonly overrides: SpawnOverrides;
  readonly materialize: SpawnMaterializer | null;
  readonly requireInReach: () => void;
  readonly autoDir: boolean;
  readonly scope: DeclaredScope | null;
  readonly trustClonedWorkspace: boolean;
  readonly parentTrustedRoot: string | null;
  readonly timer: StepTimer;

  // A headless session starts no terminal; each of its turns runs as a process of its own.
  readonly mode: 'pty' | 'headless';
  readonly outputSchema: JsonSchema | null;

  // Runs as the spawn's last step, after the harness started, so a failure here unwinds the spawn.
  readonly answer: ((session: Session) => Promise<void> | void) | null;

  // Runs in the same turn that lists the session, before any other caller can reach it.
  readonly listed: ((session: Session) => void) | null;
}
