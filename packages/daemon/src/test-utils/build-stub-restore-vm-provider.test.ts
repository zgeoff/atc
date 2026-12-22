import { expect, test } from 'bun:test';
import { waitFor } from '@zgeoff/testing';
import { buildStubRestoreVMProvider } from './build-stub-restore-vm-provider';

test('it reports itself as a remote VM with the VM capabilities and guest layout', async () => {
  const provider = buildStubRestoreVMProvider();

  expect(provider.kind).toBe('remote-vm');
  expect(provider.remote).toBeTrue();

  const guest = await provider.readGuest?.('s-1');

  expect(guest).toStrictEqual({ directory: '/tmp/atc', atc: null, signIn: null });

  expect(provider.capabilities).toStrictEqual({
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
  });
});

test('it declares the workspace flags a remote VM declares', () => {
  expect(buildStubRestoreVMProvider()).toContainEntries([
    ['cloneOnTarget', true],
    ['hostGitIdentity', true],
    ['guestWorkspaceTrust', true],
  ]);
});

test('it names the VM of a host key under the atc- prefix', () => {
  expect(buildStubRestoreVMProvider().getVMName('s-1')).toBe('atc-s-1');
});

test('it finds an existing host only once its VM exists and records each check', async () => {
  const provider = buildStubRestoreVMProvider();

  const before = await provider.checkExistingHost('s-1');

  provider.createHost('s-1');

  const after = await provider.checkExistingHost('s-1');

  expect(before).toBeFalse();
  expect(after).toBeTrue();
  expect(provider.checked).toStrictEqual(['s-1', 's-1']);
});

test('it creates the VM of a host a prepare finds missing and only that one', async () => {
  const provider = buildStubRestoreVMProvider();

  provider.createHost('s-kept');

  await provider.prepareHost({ host: 's-kept', daemonID: 'd-1' });
  await provider.prepareHost({ host: 's-new', daemonID: 'd-1' });
  await provider.prepareHost({ host: 's-new', daemonID: 'd-1' });

  expect(provider.created).toStrictEqual(['s-new']);
});

test('it refuses the next prepare as a lease refusal and leaves no VM behind', async () => {
  const provider = buildStubRestoreVMProvider();

  provider.refuseNextPrepare('UNAVAILABLE');

  const refused = provider.prepareHost({ host: 's-1', daemonID: 'd-1' });

  await expect(refused).rejects.toMatchObject({
    code: 'host_unavailable',
    message: 'VM atc-s-1 cannot be used: the VM host refused the lease (UNAVAILABLE)',
    data: { provider: 'remote-vm', problem: 'unavailable' },
  });

  expect(provider.created).toStrictEqual([]);
});

test('it lets the prepare after a refusal go through', async () => {
  const provider = buildStubRestoreVMProvider();

  provider.refuseNextPrepare('LEASED');

  await provider.prepareHost({ host: 's-1', daemonID: 'd-1' }).catch(() => {});
  await provider.prepareHost({ host: 's-1', daemonID: 'd-1' });

  expect(provider.created).toStrictEqual(['s-1']);
});

test('it holds each prepare until the hold stops', async () => {
  const provider = buildStubRestoreVMProvider();

  provider.startPrepareHold();

  const preparing = provider.prepareHost({ host: 's-1', daemonID: 'd-1' });

  await waitFor(() => {
    expect(provider.countHeldPrepares()).toBe(1);
  });

  const createdWhileHeld = [...provider.created];

  provider.stopPrepareHold();

  await preparing;

  expect(createdWhileHeld).toStrictEqual([]);
  expect(provider.created).toStrictEqual(['s-1']);
  expect(provider.countHeldPrepares()).toBe(0);
});

test('it records each prepare request, refused or not', async () => {
  const provider = buildStubRestoreVMProvider();

  provider.refuseNextPrepare('UNAVAILABLE');

  await provider.prepareHost({ host: 's-1', daemonID: 'd-1' }).catch(() => {});

  expect(provider.prepared).toStrictEqual([{ host: 's-1', daemonID: 'd-1' }]);
});
