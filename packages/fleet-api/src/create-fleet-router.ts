import { isRecord } from '@atc/core';
import type { Principal } from '@atc/protocol';
import { FLEET_ERROR_MAP, FLEET_PROCEDURE_META_SCHEMA } from '@atcx/contract';
import type { FleetProcedureMeta, GrantScope } from '@atcx/contract';
import { getAsyncIteratorObjectSchemasDetails } from '@orpc/contract';
import type { AnySchema, RouterContract } from '@orpc/contract';
import { os, walkProcedureContractsSync } from '@orpc/server';
import type { ContractedRouter } from '@orpc/server';
import { systemClock } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { buildCallerParams } from './build-caller-params';
import { buildFleetError } from './build-fleet-error';
import { buildLenientSchema } from './build-lenient-schema';
import { isRouterOfContract } from './is-router-of-contract';
import { formatScopeRemedy } from './refusals/format-scope-remedy';
import { streamFleetEvents } from './stream-fleet-events';
import { toFleetError } from './to-fleet-error';
import type { FleetCaller, FleetContext } from './types';

interface FleetRouterOptions<TContract extends RouterContract> {
  readonly caller: FleetCaller;
  readonly contract: TContract;

  // The time a stream waits out an outage on; the system clock when unset.
  readonly clock?: Pick<Clock, 'sleep'>;
}

// One router for the gateway and for one daemon. It runs the operation rules for every front door
// and reaches the daemons only through the caller it is given. Each procedure keeps the contract's
// meta and error map, so a refusal reads as an error the procedure declares.
export function createFleetRouter<TContract extends RouterContract>(
  opts: FleetRouterOptions<TContract>,
): ContractedRouter<TContract, FleetContext> {
  const tree: Record<string, unknown> = {};

  walkProcedureContractsSync(opts.contract, (contract, path) => {
    const method = path.join('.');
    const def = contract['~orpc'];
    const meta = FLEET_PROCEDURE_META_SCHEMA.parse(def.meta);
    const metaPlugins = def.metaPlugins ?? [];
    const inputSchema = findOnlySchema(def.inputSchemas);
    const outputSchema = findOnlySchema(def.outputSchemas);
    const streamed = getAsyncIteratorObjectSchemasDetails(def.outputSchemas);

    invariant(inputSchema instanceof z.ZodType, `${method} declares no zod input`);

    if (streamed !== undefined) {
      const yields = findOnlySchema(streamed.yieldSchemas);

      invariant(yields instanceof z.ZodType, `${method} declares no zod item`);

      const lenientItem = buildLenientSchema(yields);

      const stream = os
        .$context<FleetContext>()
        .meta(...metaPlugins)
        .errors({ ...FLEET_ERROR_MAP, ...def.errorMap })
        .use(async (options) => {
          refuseCaller(method, meta, options.context);

          await refuseRevokedCaller(meta, options.context);

          return options.next();
        })
        .handler(async function* stream(call) {
          const parsed = await inputSchema.safeParseAsync(call.input);

          if (!parsed.success) {
            throw buildFleetError('bad_args', {
              message: parsed.error.issues[0]?.message ?? 'invalid params',
              cause: parsed.error.issues,
            });
          }

          const cursor: unknown = isRecord(parsed.data) ? parsed.data['cursor'] : undefined;

          const events = streamFleetEvents({
            caller: opts.caller,
            clock: opts.clock ?? systemClock,
            checkAccess: () => refuseRevokedCaller(meta, call.context),
            findItemProblem: (item) => {
              const checked = lenientItem.safeParse(item);

              return checked.success ? null : (checked.error.issues[0]?.message ?? 'invalid');
            },
            principal: call.context.principal ?? undefined,
            cursor: typeof cursor === 'string' ? cursor : undefined,
            lastEventID: call.lastEventId,
            signal: call.signal,
          });

          for await (const item of events) {
            yield item;
          }
        });

      putProcedure(tree, path, stream);

      return;
    }

    invariant(outputSchema instanceof z.ZodType, `${method} declares no zod output`);

    const lenient = buildLenientSchema(outputSchema);

    const procedure = os
      .$context<FleetContext>()
      .meta(...metaPlugins)
      .errors({ ...FLEET_ERROR_MAP, ...def.errorMap })
      .use(async (options) => {
        refuseCaller(method, meta, options.context);

        await refuseRevokedCaller(meta, options.context);

        return options.next();
      })
      .handler(async (call) => {
        const context = call.context;

        if (method === 'session.spawn') {
          const requested = isRecord(call.input) ? call.input['atcAccess'] : undefined;

          refuseUngrantedAccess(requested, context.scopes, context.principal);

          if (context.readCurrentScopes !== undefined) {
            const current = await context.readCurrentScopes();

            refuseUngrantedAccess(requested, current ?? [], context.principal);
          }
        }

        const parsed = await inputSchema.safeParseAsync(call.input);

        if (!parsed.success) {
          throw buildFleetError('bad_args', {
            message: parsed.error.issues[0]?.message ?? 'invalid params',
            cause: parsed.error.issues,
          });
        }

        const params = isRecord(parsed.data) ? parsed.data : {};

        const answer = await opts.caller
          .sendRequest(method, buildCallerParams(method, params), context.principal ?? undefined)
          .catch((error: unknown) => {
            throw toFleetError(error);
          });

        await refuseCallerRevokedAfterCall(method, meta, context);

        const checked = lenient.safeParse(answer);

        if (!checked.success) {
          throw buildFleetError('internal', {
            message: `the answer to ${method} does not match its contract: ${checked.error.issues[0]?.message ?? 'invalid'}`,
          });
        }

        return answer;
      });

    putProcedure(tree, path, procedure);
  });

  invariant(isRouterOfContract(opts.contract, tree), 'the router holds every contract procedure');

  return tree;
}

// A definition lists every schema that its builder was given, and atc gives each side one.
function findOnlySchema(schemas: readonly AnySchema[] | undefined): AnySchema | undefined {
  return schemas?.length === 1 ? schemas[0] : undefined;
}

function refuseCaller(method: string, meta: FleetProcedureMeta, context: FleetContext): void {
  if (!context.scopes.includes(meta.scope)) {
    const remedy =
      meta.access === 'owner'
        ? `${method} is open to the daemon's owner only`
        : formatScopeRemedy(context.principal, [meta.scope]);

    throw buildFleetError('insufficient_scope', {
      message: `this token lacks the ${meta.scope} scope; ${remedy}`,
      data: { required: [meta.scope] },
    });
  }

  if (meta.access === 'owner' && context.principal !== null) {
    throw buildFleetError('unauthorized', {
      message: `${method} is open to the daemon's owner only`,
    });
  }
}

async function refuseRevokedCaller(meta: FleetProcedureMeta, context: FleetContext): Promise<void> {
  if (context.readCurrentScopes === undefined) {
    return;
  }

  const current = await context.readCurrentScopes();

  if (current === null || !current.includes(meta.scope)) {
    throw buildFleetError('insufficient_scope', {
      message: `this token lacks the ${meta.scope} scope; ${formatScopeRemedy(context.principal, [meta.scope])}`,
      data: { required: [meta.scope] },
    });
  }
}

function putProcedure(
  tree: Record<string, unknown>,
  path: readonly string[],
  procedure: unknown,
): void {
  let node = tree;

  for (const key of path.slice(0, -1)) {
    const child = node[key];

    if (isRecord(child)) {
      node = child;
    } else {
      const created: Record<string, unknown> = {};

      node[key] = created;
      node = created;
    }
  }

  const last = path.at(-1);

  invariant(last !== undefined, 'a procedure has a path');

  node[last] = procedure;
}

function refuseUngrantedAccess(
  requested: unknown,
  held: readonly GrantScope[],
  principal: Principal | null,
): void {
  const missing = Array.isArray(requested)
    ? requested.filter(
        (scope): scope is GrantScope =>
          typeof scope === 'string' && !held.some((scopeHeld) => scopeHeld === scope),
      )
    : [];

  if (missing.length > 0) {
    throw buildFleetError('insufficient_scope', {
      message: `atcAccess grants ${missing.join(', ')}, which this token does not hold; ${formatScopeRemedy(principal, missing)}`,
      data: { required: missing },
    });
  }
}

// The daemon has already acted, so the refusal says so: a caller that took it for a refusal before
// the call would retry an action that happened, such as an eject of a terminal adopted since.
async function refuseCallerRevokedAfterCall(
  method: string,
  meta: FleetProcedureMeta,
  context: FleetContext,
): Promise<void> {
  if (context.readCurrentScopes === undefined) {
    return;
  }

  const current = await context.readCurrentScopes();

  if (current !== null && current.includes(meta.scope)) {
    return;
  }

  if (meta.readOnly) {
    throw buildFleetError('insufficient_scope', {
      message: `this token lacks the ${meta.scope} scope; ${formatScopeRemedy(context.principal, [meta.scope])}`,
      data: { required: [meta.scope] },
    });
  }

  throw buildFleetError('insufficient_scope', {
    message: `the daemon carried out ${method} before this token lost the ${meta.scope} scope, so the call took effect and atc withholds its answer; read the session with a token that holds the read scope before any retry`,
    data: { required: [meta.scope], problem: 'revoked_after_call' },
  });
}
