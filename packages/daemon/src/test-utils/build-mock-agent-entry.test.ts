import { expect, test } from 'bun:test';
import { AGENT_ENTRY_SCHEMA } from '@atcx/contract';
import { buildMockAgentEntry } from './build-mock-agent-entry';

test('it builds an agent entry that the contract accepts', () => {
  expect(AGENT_ENTRY_SCHEMA.safeParse(buildMockAgentEntry()).success).toBe(true);
});

test('it applies overrides on top of the defaults', () => {
  expect(buildMockAgentEntry({ id: 'codex', spawnTargets: ['box'] })).toMatchObject({
    id: 'codex',
    spawnTargets: ['box'],
    kind: 'claude',
  });
});
