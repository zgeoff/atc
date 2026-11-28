import { expect, test } from 'bun:test';
import { buildMockSession } from '../test-utils/build-mock-session';
import { applySessionState } from './apply-session-state';

test('it sets the state and the cause of a blocked session', () => {
  const session = buildMockSession({ state: 'working' });

  applySessionState(session, 'blocked', 'permission');

  expect([session.state, session.blockedKind]).toStrictEqual(['blocked', 'permission']);
});

test('it drops the cause and the progress when the state changes', () => {
  const session = buildMockSession({ state: 'blocked', blockedKind: 'question', progress: 40 });

  applySessionState(session, 'working');

  expect(session).toMatchObject({ state: 'working' });
  expect(session).not.toContainKeys(['blockedKind', 'progress']);
});

test('it leaves a blocked session with no cause when the report names none', () => {
  const session = buildMockSession({ state: 'blocked', blockedKind: 'permission' });

  applySessionState(session, 'blocked');

  expect(session).not.toContainKey('blockedKind');
});

test('it ignores a cause on a state other than blocked', () => {
  const session = buildMockSession({ state: 'working' });

  applySessionState(session, 'error', 'auth');

  expect(session).not.toContainKey('blockedKind');
});
