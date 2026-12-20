import type { TurnRequest } from '../index';

export function buildMockTurnRequest(overrides: Partial<TurnRequest> = {}): TurnRequest {
  return {
    cwd: '/nonexistent/work',
    directory: '/nonexistent/session',
    prompt: 'Fix the failing parser test.',
    ...overrides,
  };
}
