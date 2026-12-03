import { AtcError } from '@atcx/contract/light';
import type { StubMemoryProvider } from './build-stub-memory-provider';
import { buildStubMemoryProvider } from './build-stub-memory-provider';

type StubRestoreVMProviderConfig = Pick<
  NonNullable<Parameters<typeof buildStubMemoryProvider>[0]>,
  'runCommand' | 'clock'
>;

export interface StubRestoreVMProvider extends StubMemoryProvider {
  readonly checkExistingHost: (host: string) => Promise<boolean>;

  readonly getVMName: (hostKey: string) => string;

  readonly checked: string[];

  readonly created: string[];

  readonly createHost: (hostKey: string) => void;

  readonly refuseNextPrepare: (code: string) => void;

  readonly startPrepareHold: () => void;
  readonly countHeldPrepares: () => number;
  readonly stopPrepareHold: () => void;
}

export function buildStubRestoreVMProvider(
  config: StubRestoreVMProviderConfig = {},
): StubRestoreVMProvider {
  const vms = new Set<string>();

  const checked: string[] = [];
  const created: string[] = [];
  let refusal: string | null = null;
  let hold: PromiseWithResolvers<void> | null = null;
  let heldPrepares = 0;

  const provider = buildStubMemoryProvider({
    ...config,
    kind: 'remote-vm',
    remote: true,
    capabilities: { headless: false, suspend: true, destroy: true },
    guest: { directory: '/tmp/atc', atc: null },
    cloneOnTarget: true,
    hostGitIdentity: true,
    guestWorkspaceTrust: true,
    prepareHost: async (request) => {
      if (hold !== null) {
        heldPrepares += 1;

        await hold.promise;

        heldPrepares -= 1;
      }

      const code = refusal;

      if (code !== null) {
        refusal = null;

        // The real provider destroys a VM that its failed prepare created, so a refused prepare
        // leaves no VM behind.

        throw new AtcError(
          'host_unavailable',
          `VM ${getVMName(request.host)} cannot be used: the VM host refused the lease (${code})`,
          { provider: 'remote-vm', problem: code.toLowerCase() },
        );
      }

      if (!vms.has(request.host)) {
        vms.add(request.host);
        created.push(request.host);
      }
    },
  });

  return {
    ...provider,
    checkExistingHost: (host) => {
      checked.push(host);

      return Promise.resolve(vms.has(host));
    },
    getVMName,
    checked,
    created,
    createHost: (hostKey) => {
      vms.add(hostKey);
    },
    refuseNextPrepare: (code) => {
      refusal = code;
    },
    startPrepareHold: () => {
      hold ??= Promise.withResolvers<void>();
    },
    countHeldPrepares: () => heldPrepares,
    stopPrepareHold: () => {
      hold?.resolve();
      hold = null;
    },
  };
}

function getVMName(hostKey: string): string {
  return `atc-${hostKey}`;
}
