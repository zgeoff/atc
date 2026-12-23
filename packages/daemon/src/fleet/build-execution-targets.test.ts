import { expect, test } from 'bun:test';
import { collectTargets } from '@atc/config';
import { buildTargetIdentity } from '@atc/store';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { buildExecutionTargets } from './build-execution-targets';

test('it builds one target per entry, in config order, each with the provider built for it', () => {
  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const built = buildExecutionTargets(
    [
      { id: 'local', provider: 'local-pty', options: {} },
      { id: 'far', provider: 'teleport', options: {} },
    ],
    (config) => ({ provider: config.id === 'local' ? local : null, problem: null }),
  );

  expect(built.targets.map((target) => [target.id, target.kind, target.provider])).toStrictEqual([
    ['local', 'local-pty', local],
    ['far', 'teleport', null],
  ]);

  expect(built.errors).toStrictEqual([]);
});

test('it records a target error for an entry whose provider reports a problem, and keeps it listed', () => {
  const built = buildExecutionTargets(
    [{ id: 'box', provider: 'remote-vm', options: { url: 'http://127.0.0.1:9' } }],
    () => ({ provider: null, problem: 'target "box" cannot reach its VM host' }),
  );

  expect(built.targets.map((target) => target.id)).toStrictEqual(['box']);

  expect(built.errors).toStrictEqual([
    { scope: 'target', target: 'box', problem: 'target "box" cannot reach its VM host' },
  ]);
});

test('it gives a remote VM target another identity when its token file path changes', () => {
  const built = buildExecutionTargets(
    [
      {
        id: 'a',
        provider: 'remote-vm',
        options: { url: 'http://127.0.0.1:9', tokenFile: '/run/credentials/one/vm-token' },
      },
      {
        id: 'b',
        provider: 'remote-vm',
        options: { url: 'http://127.0.0.1:9', tokenFile: '/run/credentials/two/vm-token' },
      },
    ],
    () => ({ provider: null, problem: null }),
  );

  expect(built.targets[0]?.identity).not.toBe(built.targets[1]?.identity);
});

test.each([[undefined], ['remote-vm'], ['the other remote VM']])(
  'it gives a remote VM target the same identity whatever its label is (%p)',
  (label) => {
    const collected = collectTargets(
      {
        box: {
          provider: 'remote-vm',
          url: 'http://127.0.0.1:9',
          ...(label === undefined ? {} : { label }),
        },
      },
      'box',
    );

    const built = buildExecutionTargets(collected.targets, () => ({
      provider: null,
      problem: null,
    }));

    expect(built.targets[0]?.identity).toBe(
      buildTargetIdentity('remote-vm', { url: 'http://127.0.0.1:9' }),
    );
  },
);

test('it carries the skillsRoots of a target onto the built target and leaves its identity alone', () => {
  const collected = collectTargets(
    { box: { provider: 'remote-vm', url: 'http://127.0.0.1:9', skillsRoots: ['/srv/skills'] } },
    'box',
  );

  const built = buildExecutionTargets(collected.targets, () => ({ provider: null, problem: null }));

  expect(built.targets).toStrictEqual([
    {
      id: 'box',
      kind: 'remote-vm',
      options: { url: 'http://127.0.0.1:9' },
      identity: buildTargetIdentity('remote-vm', { url: 'http://127.0.0.1:9' }),
      skillsRoots: ['/srv/skills'],
      provider: null,
    },
  ]);
});

test('it carries the label and the place parts of a target onto the built target', () => {
  const built = buildExecutionTargets(
    [{ id: 'box', provider: 'remote-vm', label: 'remote-vm', options: {} }],
    () => ({
      provider: null,
      problem: null,
      placeParts: {
        scope: 'shared',
        version: 'place-v1',
        parts: { url: 'https://vm.example.dev' },
      },
    }),
  );

  expect(built.targets[0]).toMatchObject({
    label: 'remote-vm',
    placeParts: { scope: 'shared', version: 'place-v1', parts: { url: 'https://vm.example.dev' } },
  });
});

test('it builds the identities a daemon stored before the providers moved into packages', () => {
  const built = buildExecutionTargets(
    [
      { id: 'local', provider: 'local-pty', options: {} },
      {
        id: 'cloud',
        provider: 'remote-vm',
        options: {
          url: 'http://vm-host.example:7070',
          tokenEnv: 'FIXTURE_IMP_TOKEN',
          image: 'atc-base',
        },
      },
    ],
    (config) => ({
      provider: null,
      problem: null,
      identityRule: new Map([
        [
          'remote-vm',
          {
            version: 'reach-v1',
            ignoredOptions: ['image', 'memoryMib', 'guestATC', 'rebindChangedAuth'],
          },
        ],
      ]).get(config.provider),
    }),
  );

  expect(built.targets.map((target) => [target.id, target.identity])).toStrictEqual([
    ['local', 'local-pty:44136fa355b3678a'],
    ['cloud', 'remote-vm:reach-v1:da53ccc1b21c58a6'],
  ]);
});

test('it builds the identity from the rule the plugin declares when its provider fails to build', () => {
  const built = buildExecutionTargets(
    [{ id: 'far', provider: 'cloud', options: { region: 'north', image: 'dev' } }],
    () => ({
      provider: null,
      problem: 'target "far" cannot reach its host',
      identityRule: { version: 'reach-v2', ignoredOptions: ['image'] },
    }),
  );

  expect(built.targets).toStrictEqual([
    {
      id: 'far',
      kind: 'cloud',
      options: { region: 'north', image: 'dev' },
      identity: buildTargetIdentity(
        'cloud',
        { region: 'north' },
        { version: 'reach-v2', ignoredOptions: [] },
      ),
      identityRule: { version: 'reach-v2', ignoredOptions: ['image'] },
      provider: null,
    },
  ]);
});

test('it gives a target whose plugin declares no rule no identity rule', () => {
  const built = buildExecutionTargets(
    [{ id: 'local', provider: 'local-pty', options: {} }],
    () => ({ provider: null, problem: null }),
  );

  expect(built.targets).toStrictEqual([
    {
      id: 'local',
      kind: 'local-pty',
      options: {},
      identity: 'local-pty:44136fa355b3678a',
      provider: null,
    },
  ]);
});
