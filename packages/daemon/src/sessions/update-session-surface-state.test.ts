import { expect, mock, test } from 'bun:test';
import type { SessionID } from '@atcx/contract';
import { createBackgroundWork } from '@zgeoff/std';
import { buildMockSession } from '../test-utils/build-mock-session';
import type { Session } from './session';
import { updateSessionSurfaceState } from './update-session-surface-state';

function setupTest() {
  const session = buildMockSession({ mode: 'headless', state: 'working' });

  const registry: { sessions: Session[]; watchedIDs: Set<SessionID> } = {
    sessions: [session],
    watchedIDs: new Set<SessionID>(),
  };

  const callbacks = {
    onEvent: mock<() => void>(),
    background: createBackgroundWork({ onError: console.error }),
  };

  const fleet = {
    emitChange: mock<() => void>(),
    tryUpdateFleetEntry: mock(() => Promise.resolve(true)),
  };

  return {
    session,
    registry,
    update: (state: typeof session.state, message: string, result?: string) => {
      updateSessionSurfaceState(
        { registry, callbacks, fleet },
        { id: session.id, state, message, result },
      );
    },
  };
}

test('it marks a finished headless turn done while no one has the session open', () => {
  const ctx = setupTest();

  ctx.update('done', 'all green', 'all green');

  expect([ctx.session.state, ctx.session.lastDetail]).toStrictEqual(['done', 'all green']);
});

test('it marks a finished headless turn idle while the owner has the session open', () => {
  const ctx = setupTest();

  ctx.registry.watchedIDs.add(ctx.session.id);
  ctx.update('done', 'all green', 'all green');

  expect(ctx.session.state).toBe('idle');
});

test('it keeps a failed headless turn as an error with the failure as its detail', () => {
  const ctx = setupTest();

  ctx.registry.watchedIDs.add(ctx.session.id);
  ctx.update('error', 'headless run failed: rate limited');

  expect([ctx.session.state, ctx.session.lastMsg, ctx.session.lastDetail]).toStrictEqual([
    'error',
    'headless run failed: rate limited',
    'headless run failed: rate limited',
  ]);
});
