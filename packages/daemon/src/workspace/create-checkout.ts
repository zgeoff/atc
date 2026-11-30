import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { StepTimer } from '@atc/core';
import type { ExecutionProvider } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';
import { createGuestClone } from './create-guest-clone';
import { createWorkspaceClone } from './create-workspace-clone';
import { emptyGuestDirectory } from './empty-guest-directory';
import type { ProgressTracker } from './materialization-progress';
import type { Landing, MaterializeDeps } from './materialize-deps';
import type { MaterializeRequest } from './materialize-request';
import { readCloneSource, writeFallbackLog } from './read-clone-source';
import { readWorkspaceTar } from './read-workspace-tar';
import { recordPhase } from './record-phase';
import { redactURLCredentials } from './redact-url-credentials';
import { resolveRemoteRef } from './resolve-remote-ref';
import type { PinnedSource } from './resolve-source';
import { sanitizeWorkspaceClone } from './sanitize-workspace-clone';
import { toDaemonError } from './to-daemon-error';

interface Checkout {
  readonly sha: string;
  readonly branch: string | null;
}

interface CloneOnTargetOptions {
  readonly pinned: PinnedSource;
  readonly landing: Landing;
  readonly transports: readonly string[];
  readonly timer: StepTimer;
}

interface CreateCheckoutOptions extends CloneOnTargetOptions {
  readonly updateProgress: ProgressTracker;
  readonly staging: string;
}

export async function createCheckout(
  request: MaterializeRequest,
  deps: MaterializeDeps,
  options: CreateCheckoutOptions,
): Promise<Checkout> {
  const onTarget = await tryCreateCloneOnTarget(request, deps, options);

  if (onTarget.kind === 'cloned') {
    return onTarget.checkout;
  }

  return transferCleanClone(request, deps, {
    ...options,
    pinned: onTarget.pinned,
    ...(onTarget.target === undefined ? {} : { target: onTarget.target }),
  });
}

async function tryCreateCloneOnTarget(
  request: MaterializeRequest,
  deps: MaterializeDeps,
  options: CloneOnTargetOptions,
): Promise<
  | { readonly kind: 'cloned'; readonly checkout: Checkout }
  | {
      readonly kind: 'upload';
      readonly pinned: PinnedSource;
      readonly target?: Checkout;
    }
> {
  const pinned = options.pinned;
  const landing = options.landing;
  const transports = options.transports;
  const timer = options.timer;

  if (deps.cloneOnTarget !== true || request.source.kind !== 'git') {
    return { kind: 'upload', pinned };
  }

  if (pinned.credential !== undefined) {
    deps.log(
      `atc: workspace for session ${request.sessionID} is uploaded from the daemon, since its source credential stays on the daemon's host`,
    );

    return { kind: 'upload', pinned };
  }

  const provider = deps.requireProvider('run');
  const log = { sessionID: request.sessionID, log: deps.log };

  const resolved = await timer.withStep('resolve-ref', async () => {
    const accepted = await readCloneSource(
      provider,
      {
        url: pinned.cloneURL,
        ref: pinned.checkout,
        ...(pinned.sha === undefined ? {} : { sha: pinned.sha }),
      },
      { ...log, clock: deps.clock },
    );

    if (accepted !== null) {
      return { accepted, ...accepted.source };
    }

    return resolveRemoteRef(
      {
        source: {
          kind: 'git',
          url: pinned.cloneURL,
          ref: pinned.checkout,
          ...(pinned.sha === undefined ? {} : { sha: pinned.sha }),
        },
        transports,
      },
      {},
      [],
    );
  });

  if (!resolved.ok) {
    throw new AtcError(resolved.code, resolved.message, { phase: 'cloning' });
  }

  const target = { sha: resolved.sha, branch: resolved.branch };

  // The host holds no ssh key, so a clone over ssh would fail there.
  const hostTransports = transports.filter((transport) => transport !== 'ssh');
  const fromSource = 'accepted' in resolved;

  if (fromSource) {
    const attempt = await tryGuestClone(provider, timer, 'clone-source', {
      host: landing.host,
      directory: landing.directory,
      url: resolved.accepted.source.url,
      originURL: pinned.cloneURL,
      sha: target.sha,
      branch: target.branch,
      transports: [...hostTransports, resolved.accepted.scheme],
    });

    if (attempt.ok) {
      return { kind: 'cloned', checkout: target };
    }

    writeFallbackLog(log, `the clone from the clone source failed: ${attempt.reason}`);

    // A host that cannot empty the directory cannot take the fallback clone, so the upload follows.
    if (!(await tryEmptyGuestDirectory(provider, landing, log))) {
      return { kind: 'upload', pinned, target };
    }
  }

  const fallback = {
    host: landing.host,
    directory: landing.directory,
    url: pinned.cloneURL,
    originURL: pinned.cloneURL,
    sha: target.sha,
    branch: target.branch,
    transports: hostTransports,
  };

  const clone = fromSource
    ? await tryGuestClone(provider, timer, 'guest-clone', fallback)
    : await timer
        .withStep('guest-clone', () => createGuestClone(provider, fallback))
        .catch((error: unknown) => {
          throw toRedactedError(error, 'transfer_failed', 'cloning');
        });

  if (!clone.ok) {
    deps.log(
      `atc: workspace for session ${request.sessionID} could not clone inside its host, so the daemon uploads it: ${redactURLCredentials(clone.reason)}`,
    );

    if (!fromSource) {
      return { kind: 'upload', pinned: { ...pinned, sha: target.sha } };
    }

    await tryEmptyGuestDirectory(provider, landing, log);

    return { kind: 'upload', pinned, target };
  }

  return { kind: 'cloned', checkout: target };
}

type GuestAttempt = { readonly ok: true } | { readonly ok: false; readonly reason: string };

// A clone with these refusals fails the spawn, since a clone from the source's own URL would hold
// the same submodules or LFS files.
const FINAL_CLONE_CODES = new Set(['has_submodules', 'lfs_unsupported']);

// A clone that fails for any reason but submodules or LFS files falls back.
async function tryGuestClone(
  provider: ExecutionProvider,
  timer: StepTimer,
  step: string,
  request: Parameters<typeof createGuestClone>[1],
): Promise<GuestAttempt> {
  try {
    const clone = await timer.withStep(step, () => createGuestClone(provider, request));

    return clone;
  } catch (error) {
    if (error instanceof AtcError && FINAL_CLONE_CODES.has(error.code)) {
      throw toRedactedError(error, 'transfer_failed', 'cloning');
    }

    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

// A command's error text can carry the origin URL, which can hold a credential.
function toRedactedError(
  error: unknown,
  code: Parameters<typeof toDaemonError>[1],
  phase: Parameters<typeof toDaemonError>[2],
): AtcError {
  const daemonError = toDaemonError(error, code, phase);

  return new AtcError(
    daemonError.code,
    redactURLCredentials(daemonError.message),
    daemonError.data,
  );
}

// The upload follows a failed cleanup, as it follows a failed clone, so a cleanup that fails only logs.
async function tryEmptyGuestDirectory(
  provider: ExecutionProvider,
  landing: Landing,
  log: Parameters<typeof writeFallbackLog>[0],
): Promise<boolean> {
  const emptied = await emptyGuestDirectory(provider, landing).catch(
    (error: unknown): GuestAttempt => ({
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    }),
  );

  if (!emptied.ok) {
    writeFallbackLog(
      log,
      `the host could not empty the workspace after a failed clone: ${emptied.reason}`,
    );
  }

  return emptied.ok;
}

interface UploadOptions extends CreateCheckoutOptions {
  // A commit and branch the source named, so the upload runs no ref lookup.
  readonly target?: Checkout;
}

async function transferCleanClone(
  request: MaterializeRequest,
  deps: MaterializeDeps,
  options: UploadOptions,
): Promise<Checkout> {
  const landing = options.landing;
  const timer = options.timer;

  const clone = await createCleanClone({
    pinned: options.pinned,
    directory: join(options.staging, 'clone'),
    transports: options.transports,
    timer,
    target: options.target,
  });

  await rm(options.staging, { recursive: true, force: true });

  await recordPhase(request, deps, options.updateProgress, {
    phase: 'transferring',
    sha: clone.sha,
  });

  try {
    await timer.withStep('transfer', () =>
      deps
        .requireProvider('transfer')
        .transferArchive(clone.archive, landing.directory, landing.host),
    );
  } catch (error) {
    throw toDaemonError(error, 'transfer_failed', 'transferring');
  }

  return { sha: clone.sha, branch: clone.branch };
}

interface CleanCloneRequest {
  readonly pinned: PinnedSource;
  readonly directory: string;
  readonly transports: readonly string[];
  readonly timer: StepTimer;
  readonly target: Checkout | undefined;
}

interface CleanClone {
  readonly sha: string;
  readonly branch: string | null;
  readonly archive: Uint8Array;
}

async function createCleanClone(request: CleanCloneRequest): Promise<CleanClone> {
  const pinned = request.pinned;
  const directory = request.directory;
  const transports = request.transports;
  const timer = request.timer;
  const target = request.target;

  const clone = await timer.withStep('clone', () =>
    createWorkspaceClone({
      source: {
        kind: 'git',
        url: pinned.cloneURL,
        ref: pinned.checkout,
        ...(pinned.sha === undefined ? {} : { sha: pinned.sha }),
      },
      directory,
      transports,
      ...(target === undefined ? {} : { target }),
      ...(pinned.credential === undefined ? {} : { credential: pinned.credential }),
    }),
  );

  if (!clone.ok) {
    const { ok: _ok, code, message, ...detail } = clone;

    throw new AtcError(code, message, { phase: 'cloning', ...detail });
  }

  const sanitized = await timer.withStep('sanitize', () =>
    sanitizeWorkspaceClone(directory, pinned.cloneURL),
  );

  if (!sanitized.ok) {
    throw new AtcError(sanitized.code, sanitized.message, { phase: 'cloning' });
  }

  const read = await timer.withStep('archive', async () => {
    const tar = readWorkspaceTar(directory);

    const bytes = await new Response(tar.stream).arrayBuffer();

    return { archive: new Uint8Array(bytes), outcome: await tar.done };
  });

  const archive = read.archive;
  const outcome = read.outcome;

  if (!outcome.ok) {
    throw new AtcError(outcome.code, outcome.message, { phase: 'cloning' });
  }

  return { sha: clone.sha, branch: clone.branch, archive };
}
