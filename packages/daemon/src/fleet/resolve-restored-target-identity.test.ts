import { expect, test } from 'bun:test';
import { buildTargetIdentity } from '@atc/store';
import { buildMockFleetEntry } from '@atc/store/test-utils/build-mock-fleet-entry';
import { toSessionID } from '@atcx/contract';
import { buildMockExecutionTarget } from '../test-utils/build-mock-execution-target';
import { buildStubRestoreVMProvider } from '../test-utils/build-stub-restore-vm-provider';
import { resolveRestoredTargetIdentity } from './resolve-restored-target-identity';

test('it restores a legacy binding once the provider confirms its remote VM exists', async () => {
  const provider = buildStubRestoreVMProvider();

  const entry = buildMockFleetEntry({
    target: 'cloud',
    targetIdentity: 'remote-vm:0123456789abcdef',
  });

  provider.createHost(entry.sessionID);

  const target = buildMockExecutionTarget({
    id: 'cloud',
    kind: 'remote-vm',
    options: { image: 'new' },
    identity: buildTargetIdentity(
      'remote-vm',
      { image: 'new' },
      { version: 'reach-v1', ignoredOptions: ['image'] },
    ),
    identityRule: { version: 'reach-v1', ignoredOptions: ['image'] },
    provider,
  });

  const identity = await resolveRestoredTargetIdentity(target, entry);

  expect(identity).toBe(target.identity);
  expect(provider.checked).toStrictEqual([entry.sessionID]);
  expect(provider.prepared).toStrictEqual([]);
});

test('it refuses a legacy binding whose remote VM is gone without creating a remote VM', async () => {
  const provider = buildStubRestoreVMProvider();

  const entry = buildMockFleetEntry({
    target: 'cloud',
    targetIdentity: 'remote-vm:0123456789abcdef',
  });

  const target = buildMockExecutionTarget({
    id: 'cloud',
    kind: 'remote-vm',
    options: { image: 'new' },
    identity: buildTargetIdentity(
      'remote-vm',
      { image: 'new' },
      { version: 'reach-v1', ignoredOptions: ['image'] },
    ),
    identityRule: { version: 'reach-v1', ignoredOptions: ['image'] },
    provider,
  });

  const identity = await resolveRestoredTargetIdentity(target, entry);

  expect(identity).toBe('remote-vm:0123456789abcdef');
  expect(provider.checked).toStrictEqual([entry.sessionID]);
  expect(provider.prepared).toStrictEqual([]);
});

test('it refuses a versioned binding to a different server even when a remote VM has the same name', async () => {
  const provider = buildStubRestoreVMProvider();

  const entry = buildMockFleetEntry({
    target: 'cloud',
    targetIdentity: buildTargetIdentity(
      'remote-vm',
      { url: 'http://server-a' },
      { version: 'reach-v1', ignoredOptions: [] },
    ),
  });

  provider.createHost(entry.sessionID);

  const target = buildMockExecutionTarget({
    id: 'cloud',
    kind: 'remote-vm',
    options: { url: 'http://server-b' },
    identity: buildTargetIdentity(
      'remote-vm',
      { url: 'http://server-b' },
      { version: 'reach-v1', ignoredOptions: [] },
    ),
    identityRule: { version: 'reach-v1', ignoredOptions: [] },
    provider,
  });

  const identity = await resolveRestoredTargetIdentity(target, entry);

  expect(identity).toBe(entry.targetIdentity);
  expect(provider.checked).toStrictEqual([]);
});

test('it checks the shared host of a legacy sub-session', async () => {
  const provider = buildStubRestoreVMProvider();

  const entry = buildMockFleetEntry({
    target: 'cloud',
    targetIdentity: 'remote-vm:0123456789abcdef',
    hostKey: toSessionID('parent-host'),
  });

  provider.createHost('parent-host');

  const target = buildMockExecutionTarget({
    id: 'cloud',
    kind: 'remote-vm',
    options: {},
    identity: buildTargetIdentity('remote-vm', {}, { version: 'reach-v1', ignoredOptions: [] }),
    identityRule: { version: 'reach-v1', ignoredOptions: [] },
    provider,
  });

  const identity = await resolveRestoredTargetIdentity(target, entry);

  expect(identity).toBe(target.identity);
  expect(provider.checked).toStrictEqual(['parent-host']);
});

test('it confirms an unversioned binding on any kind whose plugin declares an identity rule', async () => {
  const provider = buildStubRestoreVMProvider();
  const entry = buildMockFleetEntry({ target: 'far', targetIdentity: 'cloud:0123456789abcdef' });

  provider.createHost(entry.sessionID);

  const target = buildMockExecutionTarget({
    id: 'far',
    kind: 'cloud',
    options: {},
    identity: buildTargetIdentity('cloud', {}, { version: 'reach-v2', ignoredOptions: [] }),
    identityRule: { version: 'reach-v2', ignoredOptions: [] },
    provider,
  });

  const identity = await resolveRestoredTargetIdentity(target, entry);

  expect(identity).toBe(target.identity);
  expect(provider.checked).toStrictEqual([entry.sessionID]);
});

test('it leaves an unversioned binding unchecked on a kind whose plugin declares no identity rule', async () => {
  const provider = buildStubRestoreVMProvider();
  const entry = buildMockFleetEntry({ target: 'far', targetIdentity: 'cloud:0123456789abcdef' });

  provider.createHost(entry.sessionID);

  const target = buildMockExecutionTarget({
    id: 'far',
    kind: 'cloud',
    options: { region: 'north' },
    identity: buildTargetIdentity('cloud', { region: 'north' }),
    provider,
  });

  const identity = await resolveRestoredTargetIdentity(target, entry);

  expect(identity).toBe('cloud:0123456789abcdef');
  expect(provider.checked).toStrictEqual([]);
});

test('it leaves an unversioned binding of another kind unchecked', async () => {
  const provider = buildStubRestoreVMProvider();
  const entry = buildMockFleetEntry({ target: 'far', targetIdentity: 'other:0123456789abcdef' });

  provider.createHost(entry.sessionID);

  const target = buildMockExecutionTarget({
    id: 'far',
    kind: 'cloud',
    options: {},
    identity: buildTargetIdentity('cloud', {}, { version: 'reach-v2', ignoredOptions: [] }),
    identityRule: { version: 'reach-v2', ignoredOptions: [] },
    provider,
  });

  const identity = await resolveRestoredTargetIdentity(target, entry);

  expect(identity).toBe('other:0123456789abcdef');
  expect(provider.checked).toStrictEqual([]);
});
