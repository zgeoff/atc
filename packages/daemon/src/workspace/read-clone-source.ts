import type { CloneSource, CloneSourceRequest, ExecutionProvider } from '@atc/plugin-api';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';
import { checkCloneSource } from './check-clone-source';
import { redactURLCredentials } from './redact-url-credentials';

interface ReadCloneSourceOptions {
  readonly sessionID: string;
  readonly log: (line: string) => void;
  readonly clock?: Pick<Clock, 'schedule'> | undefined;
}

export interface AcceptedCloneSource {
  readonly source: CloneSource;
  readonly scheme: string;
}

// Returns null when the provider names no usable source, so the caller takes today's path.
export async function readCloneSource(
  provider: Pick<ExecutionProvider, 'cloneSource'>,
  request: CloneSourceRequest,
  options: ReadCloneSourceOptions,
): Promise<AcceptedCloneSource | null> {
  if (provider.cloneSource === undefined) {
    return null;
  }

  const answer = await askProvider(provider, request, options.clock ?? systemClock);

  if (!answer.ok) {
    writeFallbackLog(options, `the provider gave no clone source: ${answer.reason}`);

    return null;
  }

  const checked = checkCloneSource(request, answer.source);

  if (!checked.ok) {
    writeFallbackLog(options, `the clone source was refused, since ${checked.reason}`);

    return null;
  }

  return { source: checked.source, scheme: checked.scheme };
}

export function writeFallbackLog(
  options: Pick<ReadCloneSourceOptions, 'sessionID' | 'log'>,
  reason: string,
): void {
  options.log(
    `atc: workspace for session ${options.sessionID} falls back to the repository's own URL: ${redactURLCredentials(reason)}`,
  );
}

const CLONE_SOURCE_TIMEOUT_MS = 10_000;

type ProviderAnswer =
  | { readonly ok: true; readonly source: CloneSource }
  | { readonly ok: false; readonly reason: string };

async function askProvider(
  provider: Pick<ExecutionProvider, 'cloneSource'>,
  request: CloneSourceRequest,
  clock: Pick<Clock, 'schedule'>,
): Promise<ProviderAnswer> {
  const timedOut = Promise.withResolvers<ProviderAnswer>();

  const cancel = clock.schedule(() => {
    timedOut.resolve({
      ok: false,
      reason: `the provider took over ${CLONE_SOURCE_TIMEOUT_MS} ms`,
    });
  }, CLONE_SOURCE_TIMEOUT_MS);

  const answer = (async (): Promise<ProviderAnswer> => {
    try {
      const result = await provider.cloneSource?.(request);

      if (result === undefined) {
        return { ok: false, reason: 'the provider has no clone source' };
      }

      return result.ok ? { ok: true, source: result } : result;
    } catch (error) {
      return {
        ok: false,
        reason: `the provider threw: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  })();

  try {
    return await Promise.race([answer, timedOut.promise]);
  } finally {
    cancel();
  }
}
