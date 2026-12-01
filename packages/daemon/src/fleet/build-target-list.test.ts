import { expect, test } from 'bun:test';
import { buildStubCredentialBroker } from '../test-utils/build-stub-credential-broker';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { buildTargetList } from './build-target-list';

test('it lists a remote VM target as reaching the broker', () => {
  const provider = buildStubMemoryProvider({
    kind: 'remote-vm',
    remote: true,
    capabilities: { headless: false, suspend: true, destroy: true },
    credentials: { kind: 'broker', broker: buildStubCredentialBroker(), rebindChangedAuth: false },
  });

  const entries = buildTargetList(
    [{ id: 'box', kind: 'remote-vm', options: {}, identity: 'remote-vm:test', provider }],
    null,
  );

  expect(entries).toStrictEqual([
    {
      id: 'box',
      provider: 'remote-vm',
      identity: 'remote-vm:test',
      available: true,
      remote: true,
      default: false,
      capabilities: {
        spawn: true,
        attach: true,
        input: true,
        resize: true,
        kill: true,
        transfer: true,
        run: true,
        headless: false,
        suspend: true,
        destroy: true,
        relay: true,
      },
      brokerAuth: true,
    },
  ]);
});

test('it lists the local target and a target without a provider as reaching no broker', () => {
  const local = buildStubMemoryProvider({ kind: 'local-pty' });

  const entries = buildTargetList(
    [
      {
        id: 'local',
        kind: 'local-pty',
        options: {},
        identity: 'local-pty:test',
        provider: local,
      },
      { id: 'gone', kind: 'remote-vm', options: {}, identity: 'remote-vm:gone', provider: null },
    ],
    'local',
  );

  expect(entries).toStrictEqual([
    {
      id: 'local',
      provider: 'local-pty',
      identity: 'local-pty:test',
      available: true,
      remote: false,
      default: true,
      capabilities: {
        spawn: true,
        attach: true,
        input: true,
        resize: true,
        kill: true,
        transfer: true,
        run: true,
        headless: true,
        suspend: false,
        destroy: false,
        relay: false,
      },
      brokerAuth: false,
    },
    {
      id: 'gone',
      provider: 'remote-vm',
      identity: 'remote-vm:gone',
      available: false,
      remote: false,
      default: false,
      capabilities: {
        spawn: false,
        attach: false,
        input: false,
        resize: false,
        kill: false,
        transfer: false,
        run: false,
        headless: false,
        suspend: false,
        destroy: false,
        relay: false,
      },
      brokerAuth: false,
    },
  ]);
});
