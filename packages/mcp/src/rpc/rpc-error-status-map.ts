import { FLEET_ERROR_MAP } from '@atcx/contract';
import { COMMON_ERROR_STATUS_MAP } from '@orpc/server';

// oRPC answers a code that its status map leaves out with 400, which says the caller erred. A
// fleet code names no status, and most of them report a failure of a daemon or the gateway.
export const RPC_ERROR_STATUS_MAP: Readonly<Record<string, number>> = {
  ...COMMON_ERROR_STATUS_MAP,
  ...Object.fromEntries(Object.keys(FLEET_ERROR_MAP).map((code) => [code, 500])),
};
