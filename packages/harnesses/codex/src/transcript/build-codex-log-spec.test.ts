import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { buildCodexLogSpec } from './build-codex-log-spec';

function setupTest() {
  return {
    id: toAgentSessionID('01a1b2c3-d4e5-7f60-8a9b-0c1d2e3f4a5b'),
    spec: buildCodexLogSpec(() => '/home/pat/.codex'),
  };
}

test('it keeps the logs of a local session under the configured home', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({ isRemote: false, agentHome: undefined, guestSessionDirectory: null }),
  ).toBe('/home/pat/.codex');
});

test('it keeps the logs of a remote session in the home folder atc made for it', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({
      isRemote: true,
      agentHome: '/srv/atc/sessions/s-1/codex-home',
      guestSessionDirectory: '/srv/atc/sessions/s-1',
    }),
  ).toBe('/srv/atc/sessions/s-1/codex-home');
});

test('it cannot place the logs of a remote session whose home the host reported', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({
      isRemote: true,
      agentHome: '/srv/atc/sessions/s-2/codex-home',
      guestSessionDirectory: '/srv/atc/sessions/s-1',
    }),
  ).toBeNull();
});

test('it keeps the logs of a local session under the home the agent entry sets', () => {
  const spec = buildCodexLogSpec(() => '/home/pat/.codex', '/srv/codex-entry');

  expect(
    spec.resolveHome({ isRemote: false, agentHome: undefined, guestSessionDirectory: null }),
  ).toBe('/srv/codex-entry');
});

test('it cannot place the logs of a remote session whose home is unknown', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({ isRemote: true, agentHome: undefined, guestSessionDirectory: null }),
  ).toBeNull();
});

test('it takes only the rollout file that ends in the session id as the main log', () => {
  const ctx = setupTest();

  expect([
    ctx.spec.isMainLog(`rollout-2026-10-01T10-00-00-${ctx.id}.jsonl`, ctx.id),
    ctx.spec.isMainLog(`${ctx.id}.jsonl`, ctx.id),
    ctx.spec.isMainLog(`rollout-2026-10-01T10-00-00-${ctx.id}.jsonl.bak`, ctx.id),
  ]).toStrictEqual([true, false, false]);
});

test('it names no log beside the main log', () => {
  const ctx = setupTest();

  expect([
    ctx.spec.findSiblingFolder('rollout-x.jsonl'),
    ctx.spec.isSiblingLog('auth.json'),
  ]).toStrictEqual([null, false]);
});

test('it takes a compressed rollout of the session as the main log', () => {
  const ctx = setupTest();

  expect([
    ctx.spec.isMainLog(`rollout-2026-10-01T10-00-00-${ctx.id}.jsonl.zst`, ctx.id),
    ctx.spec.isMainLog(`rollout-2026-10-01T10-00-00-${ctx.id}.jsonl.zst.tmp`, ctx.id),
    ctx.spec.mainLogPattern(ctx.id),
  ]).toStrictEqual([true, false, `rollout-*-${ctx.id}.jsonl*`]);
});

test('it searches the archived sessions as well as the live ones', () => {
  const ctx = setupTest();

  expect(ctx.spec.searchFolders.map((search) => search.folder)).toStrictEqual([
    'sessions',
    'archived_sessions',
  ]);
});

test('it names the thread of a compressed main log', () => {
  const ctx = setupTest();

  expect(ctx.spec.findThread('rollout-x.jsonl.zst', 'rollout-x.jsonl.zst')).toBe('main');
});
