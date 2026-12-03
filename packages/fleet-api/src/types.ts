import type { Principal } from '@atc/protocol';
import type { GrantScope } from '@atcx/contract';
import type { ContractRouter, Meta, Router } from '@orpc/server';

// `fleet.daemons` is announced only by a caller that routes across named daemons.
export type FleetFeature = 'fleet.daemons';

export interface FleetCaller {
  readonly sendRequest: (
    method: string,
    params?: Readonly<Record<string, unknown>>,
    principal?: Principal,
  ) => Promise<Readonly<Record<string, unknown>>>;
  readonly features: ReadonlySet<FleetFeature>;

  readonly waitForDaemon: () => Promise<void>;
}

export interface FleetContext {
  // null acts as the daemon's owner: the stdio server alone passes it
  readonly principal: Principal | null;

  // the bearer's scopes; the stdio server passes all four
  readonly scopes: readonly GrantScope[];

  // The scopes the bearer holds now; null when its access is gone. Each call asks before it runs,
  // so a revoked grant acts on nothing, and a call that returns data asks again after it waited. An
  // event stream asks before each item it sends. Unset for a caller whose access nothing revokes.
  readonly readCurrentScopes?: () => Promise<readonly GrantScope[] | null>;
}

export type FleetProcedure = (
  input: Readonly<Record<string, unknown>>,
) => Promise<Readonly<Record<string, unknown>>>;

export interface FleetClient {
  readonly agents: { readonly list: FleetProcedure };
  readonly dirs: { readonly list: FleetProcedure };

  readonly daemons?: { readonly list: FleetProcedure };
  readonly session: {
    readonly list: FleetProcedure;
    readonly get: FleetProcedure;
    readonly spawn: FleetProcedure;
    readonly update: FleetProcedure;
    readonly ack: FleetProcedure;
    readonly kill: FleetProcedure;
    readonly forget: FleetProcedure;
    readonly adopt: FleetProcedure;
    readonly submit: FleetProcedure;
    readonly screen: FleetProcedure;
    readonly menu: FleetProcedure;
    readonly choose: FleetProcedure;
    readonly read: FleetProcedure;
    readonly readFull: FleetProcedure;
    readonly export: FleetProcedure;
    readonly message: FleetProcedure;
    readonly scope: { readonly add: FleetProcedure };
    readonly auth: { readonly rebind: FleetProcedure };
  };
  readonly message: { readonly get: FleetProcedure };
  readonly note: { readonly get: FleetProcedure };
  readonly answer: { readonly get: FleetProcedure };
  readonly events: { readonly read: FleetProcedure };
}

export type FleetRouter = Router<ContractRouter<Meta>, FleetContext>;
