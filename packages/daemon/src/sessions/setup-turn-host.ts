import { createStepTimer } from '@atc/core';
import type { GuestPaths, HarnessSpec, ProcessSpec } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import type { AuthSetup } from '../auth/create-auth-setup';
import { findHostRepoName } from '../auth/find-host-repo-name';
import type { HarnessAuthSetup } from '../auth/types';
import type { SessionHarnesses } from './create-session-harnesses';
import type { SessionRegistry } from './create-session-registry';
import type { Session } from './session';
import type { SessionCallbacks } from './session-callbacks';

interface TurnHostDeps {
  readonly registry: Pick<SessionRegistry, 'sessions' | 'findSessionAdapter' | 'requireExecution'>;
  readonly harnesses: Pick<SessionHarnesses, 'withHostReadying' | 'mintBridgeBinding'>;
  readonly auth: Pick<AuthSetup, 'buildBrokerSpec' | 'resolveHarnessAuth' | 'setupHarnessOnHost'>;
  readonly callbacks: Pick<SessionCallbacks, 'now' | 'onRelay'>;
}

export interface TurnHost {
  readonly guest: GuestPaths;

  // The terminal plan's env, which carries the session's auth; the turn's own env goes over it.
  readonly env: Readonly<Record<string, string>>;

  readonly broker: Pick<HarnessSpec, 'requireBroker' | 'admit'>;

  // The turn's hooks and atc MCP connections reach the daemon through the host, under a binding
  // that this takes as the turn's process starts, as a terminal start does.
  readonly bindRelay: () => NonNullable<ProcessSpec['relay']>;
}

// A turn on a remote host readies the host through the guest setup a terminal launch uses, so each
// turn runs under the host's binding as it stands, as an adopt would.
export async function setupTurnHost(deps: TurnHostDeps, session: Session): Promise<TurnHost> {
  const adapter = deps.registry.findSessionAdapter(session);

  if (adapter === null) {
    throw new AtcError('unsupported_operation', `no adapter for agent '${session.agent}'`, {
      agent: session.agent,
    });
  }

  const provider = deps.registry.requireExecution(session, 'headless').provider;

  const harnessAuth = deps.auth.resolveHarnessAuth(
    adapter,
    provider,
    session.target,
    findHostRepoName(deps.registry.sessions, session),
  );

  const auth: HarnessAuthSetup | null =
    harnessAuth === null
      ? null
      : { ...harnessAuth, mode: 'verify', targetIdentity: session.targetIdentity };

  const setup = await deps.harnesses.withHostReadying(session.hostKey, () =>
    deps.auth.setupHarnessOnHost({
      adapter,
      provider,
      id: session.id,
      hostKey: session.hostKey,
      target: session.target,
      spawnOptions: {
        prompt: '',
        resume: session.agentSessionID ?? false,
        ...(session.model === undefined ? {} : { model: session.model }),
        ...(session.effort === undefined ? {} : { effort: session.effort }),
        ...(session.pluginDirs === undefined ? {} : { pluginDirs: session.pluginDirs }),
        ...(session.tools === undefined ? {} : { tools: session.tools }),
        ...(session.permissionMode === undefined ? {} : { permissionMode: session.permissionMode }),
        ...(session.atcAccess === undefined ? {} : { atcMCP: true }),
      },
      auth,
      cwd: session.cwd,
      isNewHost: false,
      timer: createStepTimer(deps.callbacks.now),
      writesFiles: false,
    }),
  );

  const guest = setup.guest;

  if (guest === null) {
    throw new Error(`the host of session ${session.id} readied with no guest paths`);
  }

  return {
    guest,
    env: setup.plan.env,
    broker: deps.auth.buildBrokerSpec(session.hostKey, setup.plan.admission),
    bindRelay: () => {
      const binding = deps.harnesses.mintBridgeBinding(
        session.id,
        session.target,
        session.targetIdentity,
        session.hostKey,
      );

      session.bridgeEpoch = binding.epoch;

      return {
        session: session.id,
        onRelay: (relay) => {
          deps.callbacks.onRelay(binding, relay);
        },
      };
    },
  };
}
