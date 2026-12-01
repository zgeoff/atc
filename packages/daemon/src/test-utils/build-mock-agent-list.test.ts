import { expect, test } from 'bun:test';
import { AGENT_LIST_SCHEMA } from '@atcx/contract';
import { buildMockAgentList } from './build-mock-agent-list';

test('it builds an agent list that the contract accepts', () => {
  expect(AGENT_LIST_SCHEMA.safeParse(buildMockAgentList()).success).toBe(true);
});

test('it applies overrides on top of the defaults', () => {
  expect(buildMockAgentList({ agents: [] }).agents).toStrictEqual([]);
});
