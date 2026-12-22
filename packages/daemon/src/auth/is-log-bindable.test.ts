import { expect, test } from 'bun:test';
import type { GrantScope } from '@atcx/contract';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { isLogBindable } from './is-log-bindable';

function setupTest() {
  const access: readonly GrantScope[] = ['spawn', 'transcript'];

  return {
    box: { target: 'box', targetIdentity: 'remote:a' },
    root: { parent: null, spawner: null },
    old: { agentSessionID: toAgentSessionID('a-old'), isNew: false },
    access,
  };
}

test('it binds an older conversation to a session that only the owner reads', () => {
  const ctx = setupTest();
  const session = { id: toSessionID('s-1'), ...ctx.root, ...ctx.box };

  expect(isLogBindable([session], session, ctx.old)).toBeTrue();
});

test("it binds a conversation that began in a principal's session", () => {
  const ctx = setupTest();
  const session = { id: toSessionID('s-1'), ...ctx.root, ...ctx.box, spawnerPrincipal: 'ledger' };
  const wanted = { agentSessionID: toAgentSessionID('a-new'), isNew: true };

  expect(isLogBindable([session], session, wanted)).toBeTrue();
});

test("it refuses a principal's session an older conversation that no session's log is bound to", () => {
  const ctx = setupTest();
  const session = { id: toSessionID('s-1'), ...ctx.root, ...ctx.box, spawnerPrincipal: 'ledger' };

  expect(isLogBindable([session], session, ctx.old)).toBeFalse();
});

test("it refuses a principal's session the conversation of the owner's session", () => {
  const ctx = setupTest();
  const session = { id: toSessionID('s-1'), ...ctx.root, ...ctx.box, spawnerPrincipal: 'ledger' };

  const owned = {
    id: toSessionID('s-2'),
    ...ctx.root,
    ...ctx.box,
    logAgentSessionID: ctx.old.agentSessionID,
  };

  expect(isLogBindable([session, owned], session, ctx.old)).toBeFalse();
});

test('it binds a conversation that the principal already reads through another of its sessions', () => {
  const ctx = setupTest();
  const session = { id: toSessionID('s-1'), ...ctx.root, ...ctx.box, spawnerPrincipal: 'ledger' };

  const earlier = {
    id: toSessionID('s-2'),
    ...ctx.root,
    ...ctx.box,
    spawnerPrincipal: 'ledger',
    logAgentSessionID: ctx.old.agentSessionID,
  };

  expect(isLogBindable([session, earlier], session, ctx.old)).toBeTrue();
});

test('it refuses a conversation that the principal reads on another target', () => {
  const ctx = setupTest();
  const session = { id: toSessionID('s-1'), ...ctx.root, ...ctx.box, spawnerPrincipal: 'ledger' };

  const elsewhere = {
    id: toSessionID('s-2'),
    ...ctx.root,
    target: 'box',
    targetIdentity: 'remote:b',
    spawnerPrincipal: 'ledger',
    logAgentSessionID: ctx.old.agentSessionID,
  };

  expect(isLogBindable([session, elsewhere], session, ctx.old)).toBeFalse();
});

test("it refuses a spawn from a session with atc access the owner's conversation that session is on", () => {
  const ctx = setupTest();

  const owned = {
    id: toSessionID('s-1'),
    ...ctx.root,
    ...ctx.box,
    logAgentSessionID: ctx.old.agentSessionID,
  };

  const holder = {
    id: toSessionID('s-2'),
    ...ctx.root,
    ...ctx.box,
    atcAccess: ctx.access,
    logAgentSessionID: toAgentSessionID('a-holder'),
  };

  const spawned = { id: toSessionID('s-3'), parent: null, spawner: holder.id, ...ctx.box };

  expect(isLogBindable([owned, holder], spawned, ctx.old)).toBeFalse();
});

test("it binds a spawn from a session with atc access to that session's own log", () => {
  const ctx = setupTest();

  const holder = {
    id: toSessionID('s-1'),
    ...ctx.root,
    ...ctx.box,
    atcAccess: ctx.access,
    logAgentSessionID: ctx.old.agentSessionID,
  };

  const spawned = { id: toSessionID('s-2'), parent: holder.id, spawner: holder.id, ...ctx.box };

  expect(isLogBindable([holder], spawned, ctx.old)).toBeTrue();
});

test('it refuses a conversation that only one of the two who would read it reads already', () => {
  const ctx = setupTest();

  const holder = {
    id: toSessionID('s-1'),
    ...ctx.root,
    ...ctx.box,
    spawnerPrincipal: 'ledger',
    atcAccess: ctx.access,
  };

  const earlier = {
    id: toSessionID('s-2'),
    ...ctx.root,
    ...ctx.box,
    spawnerPrincipal: 'ledger',
    logAgentSessionID: ctx.old.agentSessionID,
  };

  const spawned = { id: toSessionID('s-3'), parent: null, spawner: holder.id, ...ctx.box };

  expect(isLogBindable([holder, earlier], spawned, ctx.old)).toBeFalse();
});

test('it refuses an older conversation to a starting session that has atc access itself', () => {
  const ctx = setupTest();
  const session = { id: toSessionID('s-1'), ...ctx.root, ...ctx.box, atcAccess: ctx.access };

  expect(isLogBindable([], session, ctx.old)).toBeFalse();
});
