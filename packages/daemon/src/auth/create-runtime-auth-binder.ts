import { randomUUID } from 'node:crypto';
import { formatError, getSettledValue, makeKeyedLock } from '@atc/core';
import type { CredentialBroker, LaunchTicket } from '@atc/plugin-api';
import type { RuntimeAuthBinding } from '@atc/store';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { systemClock } from '@zgeoff/std';
import { z } from 'zod';
import { assertRecordedHostName } from './assert-recorded-host-name';
import { BrokerAuthorityError } from './broker-authority-error';
import type { AuthBinding } from './build-auth-binding';
import { buildRevocationPending } from './build-revocation-pending';
import { buildStoredBindingHash } from './build-stored-binding-hash';
import { collectRescopedSecrets } from './collect-rescoped-secrets';
import { createHostAndGrants } from './create-host-and-grants';
import { createLaunchAdmissions } from './create-launch-admissions';
import { isScopedBinding } from './is-scoped-binding';
import { parseBoundSecrets } from './parse-bound-secrets';
import { planBindingReconcile } from './plan-binding-reconcile';
import { planBindingVerify } from './plan-binding-verify';
import { planLaunchAdmission } from './plan-launch-admission';
import { planReadyUpdate } from './plan-ready-update';
import { readHeldGrants } from './read-held-grants';
import { removeAttemptLocked } from './remove-attempt-locked';
import { removeRebindGrants } from './remove-rebind-grants';
import { revokeGrants } from './revoke-grants';
import type { RuntimeAuthLedger, RuntimeAuthStore } from './runtime-auth-ledger';
import { toAuthRefusal } from './to-auth-refusal';
import { tryReadGrants } from './try-read-grants';
import { tryReadHost } from './try-read-host';
import { updateBindingLocked } from './update-binding-locked';
import { verifyCleanupAuthority } from './verify-cleanup-authority';
import { verifyGate } from './verify-gate';

interface BindingRequest {
  readonly hostKey: SessionID;
  readonly target: string;
  readonly targetIdentity: string;
  readonly binding: AuthBinding;
}

interface ChangedAuthRebind {
  readonly log: (line: string) => void;
}

interface LaunchAdmission {
  readonly revision: number;
  readonly hash: string;
  readonly attemptID: string | null;
}

export interface RuntimeAuthBinder {
  readonly readBinding: (hostKey: SessionID) => Promise<RuntimeAuthBinding | null>;

  readonly createBinding: (host: CredentialBroker, request: BindingRequest) => Promise<string>;

  readonly updateReady: (hostKey: SessionID, attemptID: string) => Promise<void>;

  readonly verifyBinding: (
    host: CredentialBroker,
    hostKey: SessionID,
    binding: AuthBinding,
    rebind?: ChangedAuthRebind | null,
  ) => Promise<RuntimeAuthBinding>;

  readonly withLaunchAdmission: (
    hostKey: SessionID,
    admission: LaunchAdmission,
    kind: 'start' | 'attach',
    send: (ticket: LaunchTicket) => void,
  ) => Promise<void>;

  readonly countPendingAdmissions: (hostKey: SessionID) => number;

  readonly removeAttempt: (
    host: CredentialBroker,
    hostKey: SessionID,
    attemptID: string,
  ) => Promise<void>;

  readonly revokeBinding: (host: CredentialBroker | null, hostKey: SessionID) => Promise<void>;

  readonly updateBinding: (
    host: CredentialBroker,
    hostKey: SessionID,
    binding: AuthBinding,
  ) => Promise<number>;

  readonly forgetBinding: (host: CredentialBroker | null, hostKey: SessionID) => Promise<boolean>;

  readonly reconcileBindings: (
    findHost: (target: string) => CredentialBroker | null,
    listedHostKeys: ReadonlySet<SessionID>,
    log: (line: string) => void,
  ) => Promise<void>;
}

export function createRuntimeAuthBinder(
  store: RuntimeAuthStore,
  legacyBrokerPlaceholders: readonly string[],
  now: () => number = systemClock.now,
): RuntimeAuthBinder {
  const withHostLock = makeKeyedLock();
  const admissions = createLaunchAdmissions();
  const ledger: RuntimeAuthLedger = { store, now };

  const requireBinding = async (hostKey: SessionID): Promise<RuntimeAuthBinding> => {
    const row = await store.readAuthBinding(hostKey);

    if (row === null) {
      throw new AtcError('unsupported_operation', `host ${hostKey} has no runtime auth binding`, {
        host: hostKey,
        problem: 'no_auth_binding',
      });
    }

    return row;
  };

  const updateChangedBinding = async (
    host: CredentialBroker,
    row: RuntimeAuthBinding,
    binding: AuthBinding,
    rebind: ChangedAuthRebind,
  ): Promise<RuntimeAuthBinding> => {
    const found = await tryReadHost(host, row.hostName);

    if (
      found === null ||
      found.id !== row.hostID ||
      row.hostName !== host.getHostName(row.hostKey)
    ) {
      throw new AtcError(
        'auth_runtime_mismatch',
        `host ${row.hostName} is no longer the one host ${row.hostKey} was bound to`,
        {
          host: row.hostKey,
          hostName: row.hostName,
          recordedID: row.hostID,
          actualID: found?.id ?? null,
        },
      );
    }

    if (row.state === 'rebind_failed' && row.rebind !== null) {
      await removeRebindGrants(ledger, host, {
        hostKey: row.hostKey,
        hostName: row.hostName,
        attemptID: row.rebind.attemptID,
        bindingJSON: row.bindingJSON,
      });
    }

    const held = await tryReadGrants(host, row.hostName);

    const recorded = parseBoundSecrets(row.bindingJSON);

    const bound = new Set(binding.secrets.map((secret) => secret.secret));

    const missing = recorded.filter((secret) => bound.has(secret) && !held.includes(secret));
    const extra = held.filter((secret) => !recorded.includes(secret));

    if (missing.length > 0) {
      throw new AtcError(
        'auth_grant_missing',
        `host ${row.hostName} no longer holds ${missing.join(', ')}; atc never grants it again on its own, so rebind the host`,
        { host: row.hostKey, missing },
      );
    }

    if (extra.length > 0) {
      throw new AtcError(
        'auth_grants_mismatch',
        `host ${row.hostName} holds ${extra.join(', ')}, which its binding does not grant`,
        { host: row.hostKey, extra },
      );
    }

    const revision = await updateBindingLocked(ledger, host, row, binding);

    const before = parseBoundProfiles(row.bindingJSON);
    const added = binding.profiles.filter((profile) => !before.includes(profile));
    const removed = before.filter((profile) => !binding.profiles.includes(profile));

    rebind.log(
      `atc: rebound the runtime auth of host ${row.hostKey} from revision ${String(row.revision)} to revision ${String(revision)} (added profiles: ${formatNames(added)}; removed profiles: ${formatNames(removed)})`,
    );

    return requireBinding(row.hostKey);
  };

  const reconcileRebind = async (
    host: CredentialBroker | null,
    row: RuntimeAuthBinding,
  ): Promise<void> => {
    const rebind = row.rebind;
    const hostID = row.hostID;

    if (rebind === null) {
      return;
    }

    await withHostLock(row.hostKey, async () => {
      const current = await store.readAuthBinding(row.hostKey);

      if (
        current === null ||
        current.hostID !== hostID ||
        current.revision !== row.revision ||
        current.state !== row.state ||
        current.rebind?.attemptID !== rebind.attemptID
      ) {
        return;
      }

      await store.updateAuthBinding(row.hostKey, { state: 'rebind_failed' }, now());

      if (host === null || hostID === null) {
        return;
      }

      assertRecordedHostName(host, row);

      const found = await verifyCleanupAuthority(host, { name: row.hostName, id: hostID });

      if (found !== null) {
        await removeRebindGrants(ledger, host, {
          hostKey: row.hostKey,
          hostName: row.hostName,
          attemptID: rebind.attemptID,
          bindingJSON: row.bindingJSON,
        });
      }
    });
  };

  const removeAttempt = async (
    host: CredentialBroker,
    hostKey: SessionID,
    attemptID: string,
  ): Promise<void> => {
    await withHostLock(hostKey, () => removeAttemptLocked(ledger, host, hostKey, attemptID));
  };

  return {
    readBinding: (hostKey) => store.readAuthBinding(hostKey),

    createBinding: (host, request) =>
      withHostLock(request.hostKey, async () => {
        const hostName = host.getHostName(request.hostKey);
        const binding = request.binding;

        const [gate, existing] = await Promise.allSettled([
          verifyGate(host, hostName, binding),
          host.readHost(hostName),
        ]);

        try {
          getSettledValue(gate);
        } catch (error) {
          throw toAuthRefusal(error, host);
        }

        const attemptID = randomUUID();

        await store.createAuthBinding(
          {
            hostKey: request.hostKey,
            target: request.target,
            targetIdentity: request.targetIdentity,
            hostName,
            bindingHash: binding.hash,
            bindingJSON: JSON.stringify(binding),
            attemptID,
          },
          now(),
        );

        try {
          await createHostAndGrants(ledger, host, {
            hostKey: request.hostKey,
            hostName,
            binding,
            attemptID,
            read: existing,
          });
        } catch (error) {
          await removeAttemptLocked(ledger, host, request.hostKey, attemptID);

          throw toAuthRefusal(error, host);
        }

        return attemptID;
      }),

    updateReady: async (hostKey, attemptID) => {
      await withHostLock(hostKey, async () => {
        const row = await store.readAuthBinding(hostKey);

        if (planReadyUpdate(row, attemptID) === 'ready') {
          await store.updateAuthBinding(hostKey, { state: 'ready' }, now());
        }
      });
    },

    verifyBinding: (host, hostKey, binding, rebind = null) =>
      withHostLock(hostKey, async () => {
        const row = await store.readAuthBinding(hostKey);

        if (row === null) {
          throw new AtcError(
            'auth_blocked',
            `host ${hostKey} has no runtime auth binding, so nothing may launch on it with auth`,
            { host: hostKey, state: null },
          );
        }

        const isChanged =
          row.bindingHash !== binding.hash &&
          buildStoredBindingHash(row.bindingJSON, legacyBrokerPlaceholders) !== binding.hash;

        const plan = planBindingVerify(row, isChanged, rebind !== null);

        if (plan === 'blocked') {
          throw new AtcError(
            'auth_blocked',
            `the runtime auth of host ${hostKey} is ${row.state}; rebind it to launch again`,
            { host: hostKey, state: row.state },
          );
        }

        if (plan === 'rebind' && rebind !== null) {
          return updateChangedBinding(host, row, binding, rebind);
        }

        if (isChanged) {
          throw new AtcError(
            'auth_rebind_required',
            `the auth profiles host ${hostKey} uses changed since it was bound; rebind it to adopt them`,
            { host: hostKey, revision: row.revision, problem: 'auth_selection_changed' },
          );
        }

        const gated = verifyGate(host, row.hostName, binding);

        // A scoped binding reads grant details, which a broker without grant scopes cannot
        // answer, so it waits for the gate; any other binding reads its grants beside the gate.
        const readHeld = async () => {
          if (isScopedBinding(binding)) {
            await gated;
          }

          try {
            return await readHeldGrants(host, row.hostName, binding);
          } catch (error) {
            throw toAuthRefusal(error, host);
          }
        };

        const [gate, hostRead, grantsRead] = await Promise.allSettled([
          gated,
          tryReadHost(host, row.hostName),
          readHeld(),
        ]);

        try {
          getSettledValue(gate);
        } catch (error) {
          throw toAuthRefusal(error, host);
        }

        const found = getSettledValue(hostRead);

        if (
          found === null ||
          found.id !== row.hostID ||
          row.hostName !== host.getHostName(hostKey)
        ) {
          throw new AtcError(
            'auth_runtime_mismatch',
            `host ${row.hostName} is no longer the one host ${hostKey} was bound to`,
            {
              host: hostKey,
              hostName: row.hostName,
              recordedID: row.hostID,
              actualID: found?.id ?? null,
            },
          );
        }

        const heldGrants = getSettledValue(grantsRead);
        const held = heldGrants.map((grant) => grant.secret);
        const bound = binding.secrets.map((secret) => secret.secret);
        const missing = bound.filter((secret) => !held.includes(secret));
        const extra = held.filter((secret) => !bound.includes(secret));

        if (missing.length > 0) {
          throw new AtcError(
            'auth_grant_missing',
            `host ${row.hostName} no longer holds ${missing.join(', ')}; atc never grants it again on its own, so rebind the host`,
            { host: hostKey, missing },
          );
        }

        if (extra.length > 0) {
          throw new AtcError(
            'auth_grants_mismatch',
            `host ${row.hostName} holds ${extra.join(', ')}, which its binding does not grant`,
            { host: hostKey, extra },
          );
        }

        const rescoped = collectRescopedSecrets(binding.secrets, heldGrants);

        if (rescoped.length > 0) {
          throw new AtcError(
            'auth_grants_mismatch',
            `host ${row.hostName} holds ${rescoped.join(', ')} for other repos than its binding grants; rebind the host`,
            { host: hostKey, rescoped },
          );
        }

        if (row.bindingHash === binding.hash) {
          return row;
        }

        await store.updateAuthBinding(
          hostKey,
          { bindingHash: binding.hash, bindingJSON: JSON.stringify(binding) },
          now(),
        );

        return requireBinding(hostKey);
      }),

    withLaunchAdmission: (hostKey, admission, kind, send) =>
      withHostLock(hostKey, async () => {
        const row = await store.readAuthBinding(hostKey);

        if (row === null || planLaunchAdmission(row, admission.attemptID) === 'blocked') {
          throw new AtcError(
            'auth_blocked',
            `the runtime auth of host ${hostKey} is ${row?.state ?? 'gone'}; nothing launches on it until a rebind`,
            { host: hostKey, state: row?.state ?? null },
          );
        }

        if (
          kind === 'start' &&
          (row.revision !== admission.revision || row.bindingHash !== admission.hash)
        ) {
          throw new AtcError(
            'auth_rebind_required',
            `the runtime auth of host ${hostKey} moved to revision ${String(row.revision)} after this launch was planned`,
            { host: hostKey, revision: row.revision, problem: 'revision_moved' },
          );
        }

        // the client checks the ticket just before the request goes out, so a revoke, a rebind or
        // a forget that came first stops it unsent; the lock never spans the network
        send(admissions.createTicket(hostKey));
      }),

    countPendingAdmissions: (hostKey) => admissions.countPendingAdmissions(hostKey),

    removeAttempt,

    revokeBinding: async (host, hostKey) => {
      await withHostLock(hostKey, async () => {
        admissions.revokeAdmissions(hostKey, 'revocation_pending');

        const row = await requireBinding(hostKey);

        await store.updateAuthBinding(hostKey, { state: 'revocation_pending' }, now());

        const pending = await revokeGrants(ledger, host, row);

        if (pending.length > 0) {
          throw buildRevocationPending(hostKey, pending);
        }

        const at = now();

        await store.updateAuthBinding(hostKey, { state: 'revoked', revokedAt: at }, at);
      });
    },

    updateBinding: (host, hostKey, binding) =>
      withHostLock(hostKey, async () => {
        admissions.revokeAdmissions(hostKey, 'provisioning');

        const row = await requireBinding(hostKey);

        return updateBindingLocked(ledger, host, row, binding);
      }),

    forgetBinding: (host, hostKey) =>
      withHostLock(hostKey, async () => {
        admissions.revokeAdmissions(hostKey, 'revocation_pending');

        const row = await store.readAuthBinding(hostKey);

        if (row === null) {
          return false;
        }

        await store.updateAuthBinding(hostKey, { state: 'revocation_pending' }, now());

        if (host === null) {
          throw buildRevocationPending(hostKey, ['(host unreachable)']);
        }

        try {
          assertRecordedHostName(host, row);

          const found =
            row.hostID === null
              ? await tryReadHost(host, row.hostName)
              : await verifyCleanupAuthority(host, { name: row.hostName, id: row.hostID });

          if (found !== null && row.hostID === null) {
            throw new BrokerAuthorityError(
              'auth_runtime_mismatch',
              `host ${row.hostName} exists, but host ${hostKey} never recorded its id`,
              { hostName: row.hostName, recordedID: null, actualID: found.id },
            );
          }

          if (found !== null) {
            await host.destroyHost(hostKey);
          }

          if ((await tryReadHost(host, row.hostName)) !== null) {
            throw new Error(`host ${row.hostName} is still listed after its destroy`);
          }
        } catch (error) {
          throw buildRevocationPending(hostKey, [formatError(error)]);
        }

        await store.removeAuthBinding(hostKey);

        return true;
      }),

    reconcileBindings: async (findHost, listedHostKeys, log) => {
      const rows = await store.readAuthBindings();

      for (const row of rows) {
        const host = findHost(row.target);

        const plan = planBindingReconcile(row, {
          isOrphan: !listedHostKeys.has(row.hostKey),
          hasHost: host !== null,
        });

        try {
          if (plan === 'settle_rebind') {
            await reconcileRebind(host, row);
          }

          if (plan === 'remove_attempt' && host !== null) {
            await removeAttempt(host, row.hostKey, row.attemptID);
          }
        } catch (error) {
          log(
            `atc could not settle the runtime auth of host ${row.hostKey} (${formatError(error)}); it stays blocked`,
          );
        }
      }
    },
  };
}

const BINDING_PROFILES_SCHEMA = z.object({ profiles: z.array(z.string()) });

function parseBoundProfiles(json: string): string[] {
  const parsed = BINDING_PROFILES_SCHEMA.safeParse(JSON.parse(json));

  return parsed.success ? parsed.data.profiles : [];
}

function formatNames(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}
