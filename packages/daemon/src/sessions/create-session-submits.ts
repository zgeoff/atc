import { randomUUID } from 'node:crypto';
import type { DaemonAnswer } from '@atc/protocol';
import type { IdempotencyRecord, StateStore } from '@atc/store';
import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { z } from 'zod';
import type { IdempotencyLedger, KeyedRequest } from '../transport/create-idempotency-ledger';
import type { SessionInput } from './create-session-input';

interface SessionSubmitsDeps {
  readonly input: Pick<SessionInput, 'writeSessionLine'>;
  readonly store: Pick<StateStore, 'readTurnByEffect'>;
  readonly ledger: Pick<IdempotencyLedger, 'run'>;
}

type SubmitRefusal = 'missing' | 'dead' | 'permission_pending';

export interface SessionSubmits {
  // A keyed submit writes its turn under the key, so a resend answers that turn and types nothing.
  readonly submitSessionLine: (
    sessionID: SessionID,
    text: string,
    keyed: KeyedRequest | null,
    canProceed: () => boolean,
  ) => Promise<DaemonAnswer<'session.submit'> | SubmitRefusal>;
}

const SUBMIT_ANSWER_SCHEMA = z.object({ turn: z.number().optional() });

class SubmitRefusedError extends Error {
  readonly refusal: SubmitRefusal;

  constructor(refusal: SubmitRefusal) {
    super(`submit refused: ${refusal}`);

    this.refusal = refusal;
    this.name = 'SubmitRefusedError';
  }
}

export function createSessionSubmits(deps: SessionSubmitsDeps): SessionSubmits {
  const input = deps.input;
  const store = deps.store;
  const ledger = deps.ledger;

  const writeLine = async (
    sessionID: SessionID,
    text: string,
    effectRef: string | null,
    canProceed: () => boolean,
  ): Promise<DaemonAnswer<'session.submit'> | SubmitRefusal> => {
    const written = await input.writeSessionLine(sessionID, text, effectRef, canProceed);

    if (typeof written === 'string') {
      return written;
    }

    return written.turn === null ? {} : { turn: written.turn };
  };

  const loadReplay = async (record: IdempotencyRecord): Promise<DaemonAnswer<'session.submit'>> => {
    const result: unknown = record.result === null ? null : JSON.parse(record.result);
    const stored = SUBMIT_ANSWER_SCHEMA.safeParse(result);

    if (stored.success) {
      return stored.data;
    }

    // A key that start-up reconciliation completed has no stored answer, but its turn holds it.
    const turn = await store.readTurnByEffect(record.effectRef);

    if (turn !== null) {
      return { turn: turn.number };
    }

    throw new AtcError(
      'internal',
      `the submit under idempotency key '${record.key}' has no stored turn`,
      { effectRef: record.effectRef },
    );
  };

  return {
    submitSessionLine: async (sessionID, text, keyed, canProceed) => {
      if (keyed === null) {
        return writeLine(sessionID, text, null, canProceed);
      }

      const effectRef = `turn-${randomUUID()}`;

      try {
        return await ledger.run({
          operation: 'session.submit',
          keyed,
          effectRef,
          start: async () => {
            const written = await writeLine(sessionID, text, effectRef, canProceed);

            if (typeof written === 'string') {
              throw new SubmitRefusedError(written);
            }

            return written;
          },
          settle: () => Promise.resolve(),
          replay: loadReplay,
        });
      } catch (error) {
        if (error instanceof SubmitRefusedError) {
          return error.refusal;
        }

        throw error;
      }
    },
  };
}
