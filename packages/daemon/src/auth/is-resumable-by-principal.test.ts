import { expect, test } from 'bun:test';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { isResumableByPrincipal } from './is-resumable-by-principal';

function setupTest() {
  return {
    local: { target: 'local', targetIdentity: 'local-pty:test' },
    wanted: toAgentSessionID('wanted'),
    moved: toAgentSessionID('moved'),
  };
}

test('it lets a principal resume the conversation whose log its own session is bound to', () => {
  const ctx = setupTest();

  const session = {
    id: toSessionID('s-1'),
    parent: null,
    spawner: null,
    spawnerPrincipal: 'service:ledger',
    logAgentSessionID: ctx.wanted,
    ...ctx.local,
  };

  const wanted = { agentSessionID: ctx.wanted, ...ctx.local };

  expect(isResumableByPrincipal([session], wanted, 'service:ledger')).toBeTrue();
});

test('it lets a principal resume a conversation of a sub-session of its own session', () => {
  const ctx = setupTest();

  const sessions = [
    {
      id: toSessionID('s-1'),
      parent: null,
      spawner: null,
      spawnerPrincipal: 'service:ledger',
      ...ctx.local,
    },
    {
      id: toSessionID('s-2'),
      parent: toSessionID('s-1'),
      spawner: null,
      logAgentSessionID: ctx.wanted,
      ...ctx.local,
    },
  ];

  const wanted = { agentSessionID: ctx.wanted, ...ctx.local };

  expect(isResumableByPrincipal(sessions, wanted, 'service:ledger')).toBeTrue();
});

test.each([
  ['another principal', { spawnerPrincipal: 'service:audit' }],
  ['the owner', {}],
])('it refuses a principal the conversation of a session that %s spawned', (_label, spawned) => {
  const ctx = setupTest();

  const session = {
    id: toSessionID('s-1'),
    parent: null,
    spawner: null,
    logAgentSessionID: ctx.wanted,
    ...ctx.local,
    ...spawned,
  };

  const wanted = { agentSessionID: ctx.wanted, ...ctx.local };

  expect(isResumableByPrincipal([session], wanted, 'service:ledger')).toBeFalse();
});

test('it refuses a principal a conversation that its own session only moved to', () => {
  const ctx = setupTest();

  const session = {
    id: toSessionID('s-1'),
    parent: null,
    spawner: null,
    spawnerPrincipal: 'service:ledger',
    agentSessionID: ctx.wanted,
    logAgentSessionID: ctx.moved,
    ...ctx.local,
  };

  const wanted = { agentSessionID: ctx.wanted, ...ctx.local };

  expect(isResumableByPrincipal([session], wanted, 'service:ledger')).toBeFalse();
});

test.each([
  ['another target', { target: 'box', targetIdentity: 'local-pty:test' }],
  ['a target of the same name with another identity', { target: 'local', targetIdentity: 'old' }],
])('it refuses a principal a conversation that its own session holds on %s', (_label, held) => {
  const ctx = setupTest();

  const session = {
    id: toSessionID('s-1'),
    parent: null,
    spawner: null,
    spawnerPrincipal: 'service:ledger',
    logAgentSessionID: ctx.wanted,
    ...held,
  };

  const wanted = { agentSessionID: ctx.wanted, ...ctx.local };

  expect(isResumableByPrincipal([session], wanted, 'service:ledger')).toBeFalse();
});

test('it refuses a principal a conversation that no session holds', () => {
  const ctx = setupTest();
  const wanted = { agentSessionID: ctx.wanted, ...ctx.local };

  expect(isResumableByPrincipal([], wanted, 'service:ledger')).toBeFalse();
});
