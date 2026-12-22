import type { HarnessRelay } from '@atc/plugin-api';
import type { HookEvent } from '@atc/protocol/session';
import type { EventMsg } from '@atc/protocol/wire';
import type { MessageRecord } from '@atc/store';
import type { MessageID, SessionID } from '@atcx/contract';
import { toMessageID } from '@atcx/contract';
import { z } from 'zod';
import { isBindingCurrent } from '../auth/is-binding-current';
import type { BridgeBinding } from '../auth/is-binding-current';
import type { TapClient } from '../types';
import { parseHookLine } from './parse-hook-line';

export interface BridgeSession {
  readonly id: SessionID;
  readonly target: string;
  readonly targetIdentity: string;
  readonly hostKey: SessionID;
  readonly bridgeEpoch: number;
  readonly state: string;
  readonly lastMsg: string;
}

export interface BridgeContext {
  readonly findSession: (sessionID: SessionID) => BridgeSession | undefined;

  readonly applyHookEvent: (hookEvent: HookEvent) => Promise<void>;

  readonly applyNote: (
    sessionID: SessionID,
    payload: Readonly<Record<string, unknown>>,
    noteID: string,
  ) => Promise<boolean>;
  readonly attachTap: (
    client: TapClient,
    sessionID: SessionID,
    notices: boolean,
  ) => 'ok' | 'missing' | 'unsupported';
  readonly ackMessage: (
    client: TapClient,
    sessionID: SessionID,
    messageID: MessageID,
  ) => Promise<MessageRecord | 'not_tapping' | 'unknown'>;
  readonly ackNotice: (
    client: TapClient,
    sessionID: SessionID,
    messageID: MessageID,
  ) => Promise<MessageRecord | 'not_tapping' | 'unknown'>;
  readonly detachTap: (client: TapClient) => void;
}

const REQUEST_SCHEMA = z.looseObject({
  version: z.literal(1),
  id: z.string().min(1),
  op: z.string(),
});

const NOTE_SCHEMA = z.looseObject({
  noteID: z.string().min(1).max(128),
  payload: z.record(z.string(), z.unknown()),
});

const ACK_SCHEMA = z.looseObject({ message: z.string().min(1) });
const TAP_OPEN_SCHEMA = z.looseObject({ notices: z.boolean().optional() });

type BridgeRefusal = 'forbidden' | 'stale_binding' | 'not_tapping' | 'unknown_message';

// No secret guards this bridge: reaching the host's socket already proves the caller is inside
// that host. The per-session socket stops sessions crossing by accident, but a hostile process
// inside the same host can still connect.
export function startSessionBridge(
  relay: HarnessRelay,
  binding: Readonly<BridgeBinding>,
  ctx: BridgeContext,
): void {
  let closed = false;
  let writing: Promise<void> = Promise.resolve();

  const writeAfter = async (previous: Promise<void>, line: string): Promise<void> => {
    await previous;

    if (!closed) {
      try {
        await relay.writeLine(line);
      } catch {}
    }
  };

  const writeLine = (value: Readonly<Record<string, unknown>>): void => {
    writing = writeAfter(writing, JSON.stringify(value));
  };

  const stopAfter = async (previous: Promise<void>): Promise<void> => {
    await previous;

    stopBridge();
  };

  const stopBridge = () => {
    if (closed) {
      return;
    }

    closed = true;

    ctx.detachTap(tap);
    relay.close();
  };

  const answerRefusal = (id: string | null, code: BridgeRefusal): void => {
    writeLine({ id, ok: false, code });

    writing = stopAfter(writing);
  };

  const tap: TapClient = {
    sendEvent: (event: EventMsg) => {
      writeLine(event);

      if (event.ev === 'InboxClosed') {
        writing = stopAfter(writing);
      }
    },
  };

  const isCurrent = () => isBindingCurrent(binding, ctx.findSession(binding.sessionID));

  const applyRequest = async (
    request: Readonly<Record<string, unknown>>,
    id: string,
    op: string,
  ) => {
    if (op === 'note') {
      const parsed = NOTE_SCHEMA.safeParse(request);

      if (
        !parsed.success ||
        !(await ctx.applyNote(binding.sessionID, parsed.data.payload, parsed.data.noteID))
      ) {
        answerRefusal(id, 'forbidden');

        return;
      }

      writeLine({ id, ok: true });

      return;
    }

    if (op === 'tap.open') {
      const notices = TAP_OPEN_SCHEMA.safeParse(request).data?.notices === true;

      if (ctx.attachTap(tap, binding.sessionID, notices) !== 'ok') {
        answerRefusal(id, 'forbidden');

        return;
      }

      writeLine({ id, ok: true });

      return;
    }

    if (op === 'tap.ack' || op === 'tap.notice-ack') {
      const parsed = ACK_SCHEMA.safeParse(request);

      if (!parsed.success) {
        answerRefusal(id, 'forbidden');

        return;
      }

      const messageID = toMessageID(parsed.data.message);

      const acked =
        op === 'tap.ack'
          ? await ctx.ackMessage(tap, binding.sessionID, messageID)
          : await ctx.ackNotice(tap, binding.sessionID, messageID);

      if (acked === 'not_tapping' || acked === 'unknown') {
        const code: BridgeRefusal = acked === 'unknown' ? 'unknown_message' : 'not_tapping';

        writeLine({ id, ok: false, code });

        return;
      }

      writeLine({ id, ok: true, status: acked.status });

      return;
    }

    if (op === 'status.read') {
      const session = ctx.findSession(binding.sessionID);

      writeLine({
        id,
        ok: true,
        state: session?.state ?? 'exited',
        lastMsg: session?.lastMsg ?? '',
      });

      return;
    }

    answerRefusal(id, 'forbidden');
  };

  let applying: Promise<void> = Promise.resolve();

  const applyLine = async (line: string) => {
    if (closed) {
      return;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(line);
    } catch {
      answerRefusal(null, 'forbidden');

      return;
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      answerRefusal(null, 'forbidden');

      return;
    }

    const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(parsed));

    if (!('op' in record)) {
      const hookEvent = parseHookLine(line);

      if (!isCurrent()) {
        answerRefusal(null, 'stale_binding');

        return;
      }

      if (hookEvent === null || hookEvent.atcId !== binding.sessionID) {
        answerRefusal(null, 'forbidden');

        return;
      }

      await ctx.applyHookEvent(hookEvent);

      return;
    }

    const request = REQUEST_SCHEMA.safeParse(record);

    if (!request.success) {
      const id = typeof record['id'] === 'string' ? record['id'] : null;

      answerRefusal(id, 'forbidden');

      return;
    }

    if (!isCurrent()) {
      answerRefusal(request.data.id, 'stale_binding');

      return;
    }

    await applyRequest(record, request.data.id, request.data.op);
  };

  const stopOnceApplied = async (previous: Promise<void>): Promise<void> => {
    await previous;
    await writing;

    stopBridge();
  };

  relay.onLine((line) => {
    const previous = applying;

    applying = (async () => {
      await previous;

      try {
        await applyLine(line);
      } catch {}
    })();
  });

  // A host keeps the connection open until the daemon closes it, and accepts no new connections
  // once it holds its maximum, so the bridge must close itself after the last answer.
  relay.onEnd(() => {
    applying = stopOnceApplied(applying);
  });

  relay.onClose(() => {
    closed = true;

    ctx.detachTap(tap);
  });
}
