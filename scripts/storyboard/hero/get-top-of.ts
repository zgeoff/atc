import { NAMED_SIZE } from './constants.ts';
import type { Spot } from './types.ts';

// where an agent's lid is, for a message that leaves or reaches it
export function getTopOf(spot: Spot, size = NAMED_SIZE): Spot {
  return { x: spot.x, y: spot.y - size * 1.15 - 2 };
}
