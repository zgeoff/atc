import type { AgentEntry, GitProbeResult, SourceEntry, SourceInterpretation } from '@atcx/contract';
import { ignoreRejection } from '@zgeoff/std';
import { match } from 'ts-pattern';
import { fromPromise } from 'xstate';
import type { DaemonName } from '../fleet/session-key';
import { collectTargetPicks } from '../overlay/collect-target-picks';
import type { TargetPick } from '../overlay/collect-target-picks';
import { canTakeReading } from './can-take-reading';
import { formatPickerError } from './format-picker-error';
import {
  parseAnnouncedSources,
  parseCandidates,
  parseInterpretation,
  parseListedAgents,
  parseProbeResult,
} from './parse-candidates';
import type {
  CompletionRequest,
  DroppedAnswer,
  ListedCandidate,
  ListingRequest,
  OnDaemon,
  PickerRequest,
  SpawnPickerDeps,
} from './picker-flow';

type Answer = Readonly<Record<string, unknown>>;

export interface AgentList {
  readonly agents: readonly AgentEntry[];
  readonly targets: readonly TargetPick[];
  readonly sources: readonly SourceEntry[];
}

export type RequestOutcome =
  | { readonly kind: 'agents'; readonly list: AgentList | null; readonly failure: string | null }
  | {
      readonly kind: 'read';
      readonly request: Extract<PickerRequest, { readonly kind: 'read' }>;
      readonly accepted: { readonly index: number; readonly reading: SourceInterpretation } | null;
      readonly failures: readonly string[];
    }
  | {
      readonly kind: 'probe';
      readonly request: Extract<PickerRequest, { readonly kind: 'probe' }>;
      readonly result: GitProbeResult | null;
      readonly error: unknown;
    }
  | {
      readonly kind: 'spawn';
      readonly request: Extract<PickerRequest, { readonly kind: 'spawn' }>;
      readonly sessionID: string | null;
      readonly warnings: readonly string[];
      readonly error: unknown;
      readonly ok: boolean;
    };

export interface ListingOutcome<TRequest extends ListingRequest = ListingRequest> {
  readonly request: TRequest;
  readonly answer: Answer | null;
  readonly error: unknown;
}

export interface CompletionOutcome {
  readonly request: CompletionRequest;
  readonly candidates: readonly ListedCandidate[];
  readonly failure: string | null;
}

export function createPickerActors<TMirror extends { readonly id: string }>(
  deps: SpawnPickerDeps<TMirror>,
) {
  const sendAnswered = async (
    daemon: DaemonName,
    method: string,
    params?: Answer,
  ): Promise<{ readonly answer: Answer | null; readonly error: unknown }> => {
    try {
      return { answer: await deps.sendRequest(daemon, method, params), error: null };
    } catch (error) {
      return { answer: null, error };
    }
  };

  const reportDrop = (signal: AbortSignal, kind: DroppedAnswer) => {
    if (signal.aborted) {
      deps.onDropAnswer?.(kind);
    }
  };

  return {
    request: fromPromise<RequestOutcome, OnDaemon<PickerRequest>>(async (args) => {
      const input = args.input;

      if (input.kind === 'agents') {
        const sent = await sendAnswered(input.daemon, 'agents.list');

        reportDrop(args.signal, 'agent list');

        return {
          kind: 'agents',
          list:
            sent.answer === null
              ? null
              : {
                  agents: parseListedAgents(sent.answer['agents']),
                  targets: collectTargetPicks(sent.answer),
                  sources: parseAnnouncedSources(sent.answer['sources']),
                },
          failure: sent.answer === null ? formatPickerError(sent.error) : null,
        };
      }

      if (input.kind === 'read') {
        const failures: string[] = [];

        for (const attempt of input.attempts) {
          const sent = await sendAnswered(input.daemon, 'sources.interpret', attempt.params);

          reportDrop(args.signal, 'interpret');

          if (args.signal.aborted) {
            return { kind: 'read', request: input, accepted: null, failures };
          }

          if (sent.answer === null) {
            if (attempt.countsRefusal) {
              failures.push(formatPickerError(sent.error));
            }

            continue;
          }

          const reading = parseInterpretation(sent.answer);

          if (canTakeReading(attempt.sourceKind, reading)) {
            return {
              kind: 'read',
              request: input,
              accepted: { index: attempt.index, reading },
              failures,
            };
          }
        }

        return { kind: 'read', request: input, accepted: null, failures };
      }

      if (input.kind === 'probe') {
        const sent = await sendAnswered(input.daemon, 'git.probe', input.params);

        reportDrop(args.signal, 'probe');

        const result = sent.answer === null ? null : parseProbeResult(sent.answer);

        return {
          kind: 'probe',
          request: input,
          result,
          error:
            sent.answer !== null && result === null
              ? 'the daemon answered git.probe with a malformed result'
              : sent.error,
        };
      }

      const sent = await sendAnswered(input.daemon, 'session.spawn', input.params);

      const session =
        sent.answer === null ? null : deps.toMirrorSession(input.daemon, sent.answer['session']);

      reportDrop(args.signal, 'spawn');

      if (session !== null && !args.signal.aborted) {
        deps.upsertMirror(session);
      }

      const warnings = sent.answer?.['warnings'];

      return {
        kind: 'spawn',
        request: input,
        sessionID: session === null ? null : session.id,
        warnings: Array.isArray(warnings)
          ? warnings.filter((warning): warning is string => typeof warning === 'string')
          : [],
        error: sent.error,
        ok: sent.answer !== null,
      };
    }),

    listing: fromPromise<ListingOutcome, OnDaemon<ListingRequest>>(async (args) => {
      const request = args.input;

      const sent = await sendAnswered(request.daemon, 'sources.list', request.params);

      const dropped = match(request)
        .returnType<DroppedAnswer>()
        .with({ kind: 'path' }, () => 'directory listing')
        .with({ kind: 'git' }, (git) => {
          if (sent.answer !== null && Array.isArray(sent.answer['candidates'])) {
            ignoreRejection(
              deps.getListingCache?.(request.daemon)?.writeListing(git.key, {
                candidates: sent.answer['candidates'],
                scope: typeof sent.answer['scope'] === 'string' ? sent.answer['scope'] : git.scope,
                listedAt: git.requestedAt,
              }),
              'a listing that is not cached is read from the daemon again',
            );
          }

          return 'listing';
        })
        .exhaustive();

      reportDrop(args.signal, dropped);

      return { request, answer: sent.answer, error: sent.error };
    }),
    completion: fromPromise<CompletionOutcome, OnDaemon<CompletionRequest>>(async (args) => {
      const sent = await sendAnswered(args.input.daemon, 'sources.complete', args.input.params);

      reportDrop(args.signal, 'path completion');

      return {
        request: args.input,
        candidates:
          sent.answer === null
            ? []
            : parseCandidates(sent.answer['completions'], args.input.sourceID),
        failure: sent.answer === null ? formatPickerError(sent.error) : null,
      };
    }),
  };
}
