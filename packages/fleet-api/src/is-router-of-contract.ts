import { isRecord } from '@atc/core';
import type { RouterContract } from '@orpc/contract';
import { Procedure, walkProcedureContractsSync } from '@orpc/server';
import type { ContractedRouter } from '@orpc/server';
import type { FleetContext } from './types';

// True when the tree holds an oRPC procedure at every path of the contract, which is what makes it
// a router of that contract.
export function isRouterOfContract<TContract extends RouterContract>(
  contract: TContract,
  tree: unknown,
): tree is ContractedRouter<TContract, FleetContext> {
  let isComplete = true;

  walkProcedureContractsSync(contract, (_procedure, path) => {
    let node: unknown = tree;

    for (const key of path) {
      node = isRecord(node) ? node[key] : undefined;
    }

    isComplete &&= node instanceof Procedure;
  });

  return isComplete;
}
