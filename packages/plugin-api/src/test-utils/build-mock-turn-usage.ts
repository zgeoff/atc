import type { TurnUsage } from '@atcx/contract';
import { faker } from '@faker-js/faker';

export function buildMockTurnUsage(overrides: Partial<TurnUsage> = {}): TurnUsage {
  return {
    inputTokens: faker.number.int({ min: 1, max: 50_000 }),
    outputTokens: faker.number.int({ min: 1, max: 5000 }),
    cacheReadTokens: faker.number.int({ min: 0, max: 200_000 }),
    cacheWriteTokens: faker.number.int({ min: 0, max: 20_000 }),
    costUsd: faker.number.float({ min: 0, max: 2, fractionDigits: 4 }),
    turns: faker.number.int({ min: 1, max: 30 }),
    durationMs: faker.number.int({ min: 100, max: 600_000 }),
    models: {},
    ...overrides,
  };
}
