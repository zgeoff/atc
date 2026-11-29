import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { buildIdleNoticeEvent } from './build-idle-notice-event';

test('it reports a heartbeat that marks the agent idle, with the session id the line held', () => {
  expect(buildIdleNoticeEvent('c-1')).toStrictEqual({
    kind: 'heartbeat',
    agentSessionID: toAgentSessionID('c-1'),
    idle: true,
  });
});

test('it leaves out the session id of a line that held none', () => {
  expect(buildIdleNoticeEvent(undefined)).toStrictEqual({ kind: 'heartbeat', idle: true });
});
