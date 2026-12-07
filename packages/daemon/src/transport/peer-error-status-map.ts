import { ERROR_CODES } from '@atcx/contract/light';
import { COMMON_ERROR_STATUS_MAP } from '@orpc/client';

// oRPC answers a code that its status map leaves out with 400, which says the caller erred. An
// atc code names no status, and most of them report a failure of the daemon.
export const PEER_ERROR_STATUS_MAP: Readonly<Record<string, number>> = {
  ...COMMON_ERROR_STATUS_MAP,
  ...Object.fromEntries(ERROR_CODES.map((code) => [code, 500])),
};
