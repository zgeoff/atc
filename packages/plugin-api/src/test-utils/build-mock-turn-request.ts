import { toSessionID } from '@atcx/contract';
import type { TurnRequest } from '../index';

export function buildMockTurnRequest(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return {
    session: toSessionID('s_turn'),
    turn: 1,
    turnToken: 'turn-token',
    previousFailure: null,
    bridgeSocket: '/nonexistent/reporter.sock',
    cwd: '/nonexistent/work',
    directory: '/nonexistent/session',
    prompt: 'Fix the failing parser test.',
    ...overrides,
  };
}
