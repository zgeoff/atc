import type { SessionID } from '@atcx/contract';
import { toSessionID } from '@atcx/contract';
import { init } from '@paralleldrive/cuid2';

const createID = init({ length: 10 });

// random rather than counted: the fleet row keeps the id across daemon restarts and restores
export function mintSessionID(): SessionID {
  return toSessionID(createID());
}
