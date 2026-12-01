import { expect, test } from 'bun:test';
import { buildTargetIdentity } from '@atc/store';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildTargetAccess } from './build-target-access';

function setupTest() {
  const localIdentity = buildTargetIdentity('local-pty', {});

  const targets = new Map([
    ['local', buildMockExecutionTarget({ id: 'local', identity: localIdentity })],
    ['box', buildMockExecutionTarget({ id: 'box', identity: 'local-pty:box' })],
  ]);

  return { localIdentity, targets };
}

test('it lets a config with no principals use only the local target at its default options', () => {
  const ctx = setupTest();
  const access = buildTargetAccess(null, ctx.targets, 'client-a');

  expect([
    access.canUse({ target: 'local', targetIdentity: ctx.localIdentity }),
    access.canUse({ target: 'box', targetIdentity: 'local-pty:box' }),
  ]).toStrictEqual([true, false]);
});

test('it refuses a config with no principals a local target that holds other options', () => {
  const ctx = setupTest();
  const shellIdentity = buildTargetIdentity('local-pty', { shell: 'zsh' });

  const targets = new Map([
    [
      'local',
      buildMockExecutionTarget({ id: 'local', options: { shell: 'zsh' }, identity: shellIdentity }),
    ],
  ]);

  const access = buildTargetAccess(null, targets, 'client-a');

  expect([
    access.canUse({ target: 'local', targetIdentity: shellIdentity }),
    access.canUse({ target: 'local', targetIdentity: ctx.localIdentity }),
  ]).toStrictEqual([false, true]);
});

test.each([
  ['a principal the config does not hold', 'client-c'],
  ['a principal granted an empty list', 'client-b'],
])('it grants %s no target', (_label, principal) => {
  const ctx = setupTest();

  const principals = new Map([
    ['client-a', ['local', 'box']],
    ['client-b', []],
  ]);

  const access = buildTargetAccess(principals, ctx.targets, principal);

  expect([
    access.canUse({ target: 'local', targetIdentity: ctx.localIdentity }),
    access.canUse({ target: 'box', targetIdentity: 'local-pty:box' }),
  ]).toStrictEqual([false, false]);
});

test.each([
  ['a principal granted only local', 'narrow', [true, false]],
  ['a principal granted both targets', 'wide', [true, true]],
])('it grants %s only the targets it lists', (_label, principal, expected) => {
  const ctx = setupTest();

  const principals = new Map([
    ['narrow', ['local']],
    ['wide', ['local', 'box']],
  ]);

  const access = buildTargetAccess(principals, ctx.targets, principal);

  expect([
    access.canUse({ target: 'local', targetIdentity: ctx.localIdentity }),
    access.canUse({ target: 'box', targetIdentity: 'local-pty:box' }),
  ]).toStrictEqual(expected);
});

test('it grants no target a principal lists that the config does not define', () => {
  const ctx = setupTest();
  const access = buildTargetAccess(new Map([['narrow', ['gone']]]), ctx.targets, 'narrow');

  expect(access.canUse({ target: 'gone', targetIdentity: 'local-pty:gone' })).toBeFalse();
});

test('it ties a grant to the identity its target held when the config was read', () => {
  const ctx = setupTest();
  const access = buildTargetAccess(new Map([['narrow', ['box']]]), ctx.targets, 'narrow');

  expect(access.canUse({ target: 'box', targetIdentity: 'local-pty:other' })).toBeFalse();
});
