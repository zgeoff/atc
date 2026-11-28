import { expect, mock, test } from 'bun:test';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { updateSessionAttention } from './update-session-attention';

function setupTest() {
  const provider = buildStubMemoryProvider();

  const pty = provider.spawnHarness({
    session: 's-1',
    host: 's-1',
    bin: 'claude',
    args: [],
    cwd: '/work/proj',
    env: {},
    cols: 80,
    rows: 24,
  });

  const session = buildMockSession({ state: 'working', pty });
  const registry = { sessions: [session] };
  const callbacks = { onEvent: mock<() => void>() };
  const fleet = { emitChange: mock<() => void>() };

  return {
    session,
    update: (state: 'blocked' | 'working' | 'done', message: string) =>
      updateSessionAttention({ registry, callbacks, fleet }, session.id, state, message),
  };
}

test('it raises a working session to blocked with the screen message', () => {
  const ctx = setupTest();
  const changed = ctx.update('blocked', 'waiting at a prompt');

  expect([changed, ctx.session.state, ctx.session.lastMsg]).toStrictEqual([
    true,
    'blocked',
    'waiting at a prompt',
  ]);
});

test('it lowers a session that the screen blocked', () => {
  const ctx = setupTest();

  ctx.update('blocked', 'waiting at a prompt');

  const changed = ctx.update('working', 'working');

  expect([changed, ctx.session.state]).toStrictEqual([true, 'working']);
});

test('it never lowers a wait that a hook named', () => {
  const ctx = setupTest();

  ctx.session.state = 'blocked';
  ctx.session.blockedKind = 'permission';

  const changed = ctx.update('working', 'working');

  expect([changed, ctx.session.state, ctx.session.blockedKind]).toStrictEqual([
    false,
    'blocked',
    'permission',
  ]);
});

test('it never raises an exited session', () => {
  const ctx = setupTest();

  ctx.session.state = 'exited';

  expect(ctx.update('blocked', 'waiting at a prompt')).toBeFalse();
});
