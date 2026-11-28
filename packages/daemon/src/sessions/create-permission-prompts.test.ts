import { expect, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { EventMsg } from '@atc/protocol/wire';
import { toSessionID } from '@atcx/contract';
import { buildMockSession } from '../test-utils/build-mock-session';
import { createPermissionPrompts } from './create-permission-prompts';

function setupTest() {
  const emitted: EventMsg[] = [];

  const permissions = createPermissionPrompts({
    clock: buildStubClock(1_000_000),
    emitEvent: (event) => {
      emitted.push(event);
    },
    findHookScope: () => null,
  });

  return { emitted, permissions };
}

test('it opens a request when a session enters blocked', () => {
  const ctx = setupTest();
  const session = buildMockSession({ id: toSessionID('s-1'), state: 'working' });

  ctx.permissions.recordSessionEvent('added', session);

  session.state = 'blocked';
  session.lastMsg = 'Allow the edit?';

  ctx.permissions.recordSessionEvent('state', session);

  expect(ctx.emitted).toMatchObject([
    { ev: 'PermissionRequested', sessionID: 's-1', message: 'Allow the edit?', respondable: false },
  ]);
});

test('it opens one request while a session stays in blocked', () => {
  const ctx = setupTest();
  const session = buildMockSession({ id: toSessionID('s-1'), state: 'blocked' });

  ctx.permissions.recordSessionEvent('state', session);
  ctx.permissions.recordSessionEvent('state', session);

  expect(ctx.emitted).toHaveLength(1);
});

test('it dismisses the pending request when a session leaves blocked', () => {
  const ctx = setupTest();
  const session = buildMockSession({ id: toSessionID('s-1'), state: 'blocked' });

  ctx.permissions.recordSessionEvent('state', session);

  session.state = 'working';

  ctx.permissions.recordSessionEvent('state', session);

  expect(ctx.emitted.at(-1)).toMatchObject({ ev: 'PermissionResolved', decision: 'dismissed' });
});

test('it dismisses the pending request of a removed session', () => {
  const ctx = setupTest();
  const session = buildMockSession({ id: toSessionID('s-1'), state: 'blocked' });

  ctx.permissions.recordSessionEvent('state', session);
  ctx.permissions.recordSessionEvent('removed', session);

  expect(ctx.emitted.at(-1)).toMatchObject({ ev: 'PermissionResolved', decision: 'dismissed' });
});

test('it finds the session of an open request', () => {
  const ctx = setupTest();

  ctx.permissions.recordSessionEvent(
    'state',
    buildMockSession({ id: toSessionID('s-1'), state: 'blocked' }),
  );

  const [requested] = ctx.emitted;
  const request = String(requested?.['request']);

  expect(ctx.permissions.findSessionID(request)).toBe(toSessionID('s-1'));
});

test('it refuses an answer to a request it did not open', () => {
  const ctx = setupTest();

  expect(ctx.permissions.answer('p-unknown', 'allow')).toBe('unknown');
});
