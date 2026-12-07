import type { AnyMetaPlugin } from '@orpc/contract';
import type { ProcedureMeta } from './procedure-meta';

// oRPC's own meta helper nests each value under a name. The readers of a procedure's meta parse
// its fields at the top level, so this plugin spreads them there.
export function buildMetaPlugin(
  value: ProcedureMeta & Readonly<Record<string, unknown>>,
): AnyMetaPlugin {
  return { name: 'atc', init: (meta) => ({ ...meta, ...value }) };
}
