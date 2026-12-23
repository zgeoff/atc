import type { AgentID } from '@atc/core';
import type { SpawnOverrides } from '@atc/plugin-api';
import type { DeclaredScope } from '@atc/protocol';
import type { AgentSessionID, GrantScope, JsonSchema, SessionID } from '@atcx/contract';
import type { Session } from './session';
import type { SpawnMaterializer } from './spawn-materializer';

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
  readonly answer?: ((session: Session) => Promise<void> | void) | null | undefined;
  readonly listed?: ((session: Session) => void) | null | undefined;
  readonly mode?: 'pty' | 'headless' | undefined;
  readonly outputSchema?: JsonSchema | null | undefined;
}
