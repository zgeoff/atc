import { expect, test } from 'bun:test';
import { pickAgentSession } from './pick-agent-session.ts';

test.each([
  {
    args: ['-p', '--verbose'],
    picked: { agentSessionID: 'fake-s-1', isResumed: false },
  },
  {
    args: ['-p', '--resume', 'fake-s-0', '--verbose'],
    picked: { agentSessionID: 'fake-s-0', isResumed: true },
  },
  {
    args: ['-p', '--resume=fake-s-0'],
    picked: { agentSessionID: 'fake-s-0', isResumed: true },
  },
  {
    args: ['-p', '--resume', '--verbose'],
    picked: { agentSessionID: 'fake-s-1', isResumed: false },
  },
  {
    args: ['-p', '--resume'],
    picked: { agentSessionID: 'fake-s-1', isResumed: false },
  },
])('it picks $picked.agentSessionID for $args', (row) => {
  expect(pickAgentSession(row.args, 's-1')).toStrictEqual(row.picked);
});
