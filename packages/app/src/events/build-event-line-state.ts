import type { EventLineState } from './types';

export function buildEventLineState(): EventLineState {
  return { names: new Map(), requests: new Map() };
}
