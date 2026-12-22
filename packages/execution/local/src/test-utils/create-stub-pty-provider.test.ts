import { expect, mock, test } from 'bun:test';
import { registerTestCleanup, waitFor } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { createLocalPTYProvider } from '../create-local-pty-provider';
import { createStubPTYProvider } from './create-stub-pty-provider';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-stub-pty-provider-');

  return { directory: temporaryDirectory.path };
}

test('it reports the local provider kind and capabilities by default', () => {
  const provider = createStubPTYProvider();

  expect({ kind: provider.kind, capabilities: provider.capabilities }).toStrictEqual({
    kind: 'local-pty',
    capabilities: createLocalPTYProvider().capabilities,
  });
});

test('it reports the kind and capabilities the test gives it', () => {
  const provider = createStubPTYProvider({ kind: 'remote-vm', capabilities: { suspend: true } });

  expect({ kind: provider.kind, capabilities: provider.capabilities }).toStrictEqual({
    kind: 'remote-vm',
    capabilities: { ...createLocalPTYProvider().capabilities, suspend: true },
  });
});

test('it reports each spec and runs the harness on a real terminal', async () => {
  const ctx = setupTest();
  const onSpawn = mock(() => {});
  const provider = createStubPTYProvider({ onSpawn });
  const output: string[] = [];

  const spec = {
    session: 's-1',
    host: 's-1',
    bin: 'printf',
    args: ['stub-harness-ran'],
    cwd: ctx.directory,
    env: {},
    cols: 80,
    rows: 24,
  };

  const harness = provider.spawnHarness(spec);

  registerTestCleanup(() => {
    harness.kill();
  });

  harness.onData((data) => {
    output.push(data);
  });

  await waitFor(() => {
    expect(output.join('')).toInclude('stub-harness-ran');
  });

  expect(onSpawn).toHaveBeenCalledExactlyOnceWith(spec);
});

test('it readies a host through the operation the test gives it', async () => {
  const prepareHost = mock(() => Promise.resolve());
  const provider = createStubPTYProvider({ prepareHost });

  await provider.prepareHost({ host: 'h-1', daemonID: 'd-1' });

  expect(prepareHost).toHaveBeenCalledExactlyOnceWith({ host: 'h-1', daemonID: 'd-1' });
});

test('it puts a host to sleep through the operation the test gives it', async () => {
  const suspendHost = mock(() => Promise.resolve());
  const provider = createStubPTYProvider({ suspendHost });

  await provider.suspendHost('h-1');

  expect(suspendHost).toHaveBeenCalledExactlyOnceWith('h-1');
});

test('it destroys a host through the operation the test gives it', async () => {
  const destroyHost = mock(() => Promise.resolve());
  const provider = createStubPTYProvider({ destroyHost });

  await provider.destroyHost('h-1');

  expect(destroyHost).toHaveBeenCalledExactlyOnceWith('h-1');
});

test('it rejects a sleep as the local provider does when the test gives none', async () => {
  await expect(createStubPTYProvider().suspendHost('h-1')).rejects.toThrowWithMessage(
    Error,
    'the local-pty provider cannot suspend host h-1',
  );
});

test('it rejects a destroy as the local provider does when the test gives none', async () => {
  await expect(createStubPTYProvider().destroyHost('h-1')).rejects.toThrowWithMessage(
    Error,
    'the local-pty provider cannot destroy host h-1',
  );
});
