import { oc } from '@orpc/contract';
import type { AnyMetaPlugin, Meta } from '@orpc/contract';
import { buildMetaPlugin } from '../daemon-contract/build-meta-plugin';
import { PROCEDURE_META_SCHEMA } from '../daemon-contract/procedure-meta';
import { FLEET_ERROR_MAP } from './fleet-error-map';
import { FLEET_PROCEDURE_SCOPES } from './fleet-procedure-scopes';
import type { FleetProcedureName } from './fleet-procedure-scopes';

export const FLEET_BASE = oc
  .meta(buildMetaPlugin({ access: 'principal', readOnly: false, keyed: false, scope: 'read' }))
  .errors(FLEET_ERROR_MAP);

interface DaemonProcedure {
  readonly '~orpc': { readonly meta: Meta };
}

// A fleet procedure takes its access, readOnly and keyed from the daemon procedure it fronts.
export function buildFleetMeta(daemon: DaemonProcedure, name: FleetProcedureName): AnyMetaPlugin {
  const meta = PROCEDURE_META_SCHEMA.parse(daemon['~orpc'].meta);

  return buildMetaPlugin({
    access: meta.access,
    readOnly: meta.readOnly,
    keyed: meta.keyed,
    scope: FLEET_PROCEDURE_SCOPES[name],
  });
}
