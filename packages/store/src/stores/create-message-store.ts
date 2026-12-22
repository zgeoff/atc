import type { AgentSessionID, MessageID, SessionID } from '@atcx/contract';
import { toAgentSessionID, toMessageID, toSessionID } from '@atcx/contract';
import { MESSAGE_SENDER_SCHEMA } from '@atcx/contract/light';
import type { MessageSender } from '@atcx/contract/light';
import { sql } from 'kysely';
import type { Expression, ExpressionBuilder, Kysely, SqlBool } from 'kysely';
import { getMessageSources } from '../messages/get-message-sources';
import type { MessageOwner } from '../messages/message-owner';
import type { MessageRecord, TurnSibling } from '../messages/message-record';
import type { StateStoreSchema } from '../sqlite/state-store-schema';

export interface UpdateMessagesAnsweredOptions {
  readonly answer: string;
  readonly at: number;
  readonly turn?: string | null;
}

export interface UpdateMessagesUnansweredOptions {
  readonly reason: string;
  readonly at: number;
  readonly turn?: string | null;
}

export interface MessageStore {
  readonly writeMessage: (record: MessageRecord) => Promise<void>;
  readonly readPendingMessages: (owner: MessageOwner) => Promise<MessageRecord[]>;

  readonly readUnsettledMessages: (owner: MessageOwner) => Promise<MessageRecord[]>;
  readonly readMessage: (id: MessageID, owner: MessageOwner) => Promise<MessageRecord | null>;
  readonly readMessageByID: (id: MessageID) => Promise<MessageRecord | null>;

  readonly readTurnSiblings: (record: MessageRecord) => Promise<TurnSibling[]>;
  readonly updateMessageDelivered: (
    id: MessageID,
    owner: MessageOwner,
    at: number,
  ) => Promise<MessageRecord | null>;

  readonly updateMessagesAnswered: (
    ids: readonly MessageID[],
    owner: MessageOwner,
    options: UpdateMessagesAnsweredOptions,
  ) => Promise<MessageRecord[]>;

  readonly updateMessagesUnanswered: (
    ids: readonly MessageID[],
    owner: MessageOwner,
    options: UpdateMessagesUnansweredOptions,
  ) => Promise<MessageRecord[]>;

  readonly updateDeliveredMessagesUnanswered: (
    owner: MessageOwner,
    reason: string,
    at: number,
  ) => Promise<MessageRecord[]>;

  // The session is gone for good, so no process will take its messages, queued or delivered.
  readonly updateUnsettledMessagesUnanswered: (
    owner: MessageOwner,
    reason: string,
    at: number,
  ) => Promise<MessageRecord[]>;

  readonly readPendingNotices: (senderSession: SessionID) => Promise<MessageRecord[]>;

  readonly updateNoticeDelivered: (
    id: MessageID,
    senderSession: SessionID,
    at: number,
  ) => Promise<MessageRecord | null>;

  // Moves the session's messages to the conversation it changed to, with those addressed to a
  // session that is gone. A message addressed to one of the other listed sessions stays, because
  // that session may still be on the previous conversation.
  readonly updateMessageOwner: (
    atcID: SessionID,
    previous: AgentSessionID | undefined,
    next: AgentSessionID,
    others: readonly SessionID[],
  ) => Promise<void>;
}

export function createMessageStore(db: Kysely<StateStoreSchema>): MessageStore {
  return {
    writeMessage: async (record) => {
      await db
        .insertInto('messages')
        .values({
          id: record.id,
          atc_id: record.atcID,
          agent_session_id: record.agentSessionID ?? null,
          sender: record.from,
          sender_kind: record.sender?.kind ?? null,
          sender_id: findSenderID(record.sender),
          text: record.text,
          status: record.status,
          sent_at: record.sentAt,
          delivered_at: record.deliveredAt ?? null,
          answered_at: record.answeredAt ?? null,
          answer: record.answer ?? null,
          unanswered_at: record.unansweredAt ?? null,
          unanswered_reason: record.unansweredReason ?? null,
          sender_session: record.senderSession ?? null,
          notice_queued_at: record.noticeQueuedAt ?? null,
          notice_delivered_at: record.noticeDeliveredAt ?? null,
        })
        .execute();
    },

    readPendingMessages: async (owner) => {
      const rows = await db
        .selectFrom('messages')
        .selectAll()
        .where('status', '=', 'queued')
        .where((eb) => buildOwnerFilter(eb, owner))
        .orderBy('sent_at', 'asc')
        .orderBy(sql`rowid`, 'asc')
        .execute();

      return rows.map((row) => toMessageRecord(row));
    },

    readUnsettledMessages: async (owner) => {
      const rows = await db
        .selectFrom('messages')
        .selectAll()
        .where('status', 'in', ['queued', 'delivered'])
        .where((eb) => buildOwnerFilter(eb, owner))
        .orderBy('sent_at', 'asc')
        .orderBy(sql`rowid`, 'asc')
        .execute();

      return rows.map((row) => toMessageRecord(row));
    },

    readMessage: async (id, owner) => {
      const row = await db
        .selectFrom('messages')
        .selectAll()
        .where('id', '=', id)
        .where((eb) => buildOwnerFilter(eb, owner))
        .executeTakeFirst();

      return row === undefined ? null : toMessageRecord(row);
    },

    readMessageByID: async (id) => {
      const row = await db
        .selectFrom('messages')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();

      return row === undefined ? null : toMessageRecord(row);
    },

    readTurnSiblings: async (record) => {
      if (record.turn === undefined || record.status !== 'answered') {
        return [];
      }

      const owner: MessageOwner =
        record.agentSessionID === undefined
          ? { atcID: record.atcID }
          : { atcID: record.atcID, agentSessionID: record.agentSessionID };

      const rows = await db
        .selectFrom('messages')
        .select(['id', 'atc_id'])
        .where('turn_id', '=', record.turn)
        .where('status', '=', 'answered')
        .where('id', '!=', record.id)
        .where((eb) => buildOwnerFilter(eb, owner))
        .orderBy('sent_at', 'asc')
        .orderBy(sql`rowid`, 'asc')
        .execute();

      return rows.map((row) => ({ id: toMessageID(row.id), atcID: toSessionID(row.atc_id) }));
    },

    updateMessageDelivered: async (id, owner, at) => {
      const row = await db
        .updateTable('messages')
        .set({ status: 'delivered', delivered_at: at })
        .where('id', '=', id)
        .where('status', 'in', getMessageSources('delivered'))
        .where((eb) => buildOwnerFilter(eb, owner))
        .returningAll()
        .executeTakeFirst();

      return row === undefined ? null : toMessageRecord(row);
    },

    updateMessagesAnswered: async (ids, owner, options) => {
      if (ids.length === 0) {
        return [];
      }

      const rows = await db
        .updateTable('messages')
        .set((eb) => ({
          status: 'answered',
          answered_at: options.at,
          answer: options.answer,
          turn_id: options.turn ?? null,
          notice_queued_at: buildNoticeQueuedAt(eb, options.at),
        }))
        .where('id', 'in', ids)
        .where('status', 'in', getMessageSources('answered'))
        .where((eb) => buildOwnerFilter(eb, owner))
        .returningAll()
        .execute();

      return rows
        .map((row) => toMessageRecord(row))
        .toSorted((left, right) => left.sentAt - right.sentAt);
    },

    updateMessagesUnanswered: async (ids, owner, options) => {
      if (ids.length === 0) {
        return [];
      }

      const rows = await db
        .updateTable('messages')
        .set((eb) => ({
          status: 'unanswered',
          unanswered_at: options.at,
          unanswered_reason: options.reason,
          turn_id: options.turn ?? null,
          notice_queued_at: buildNoticeQueuedAt(eb, options.at),
        }))
        .where('id', 'in', ids)
        .where('status', 'in', getMessageSources('unanswered'))
        .where((eb) => buildOwnerFilter(eb, owner))
        .returningAll()
        .execute();

      return rows
        .map((row) => toMessageRecord(row))
        .toSorted((left, right) => left.sentAt - right.sentAt);
    },

    updateDeliveredMessagesUnanswered: async (owner, reason, at) => {
      const rows = await db
        .updateTable('messages')
        .set((eb) => ({
          status: 'unanswered',
          unanswered_at: at,
          unanswered_reason: reason,
          notice_queued_at: buildNoticeQueuedAt(eb, at),
        }))
        .where('status', 'in', getMessageSources('unanswered', ['delivered']))
        .where((eb) => buildOwnerFilter(eb, owner))
        .returningAll()
        .execute();

      return rows
        .map((row) => toMessageRecord(row))
        .toSorted((left, right) => left.sentAt - right.sentAt);
    },

    updateUnsettledMessagesUnanswered: async (owner, reason, at) => {
      const rows = await db
        .updateTable('messages')
        .set((eb) => ({
          status: 'unanswered',
          unanswered_at: at,
          unanswered_reason: reason,
          notice_queued_at: buildNoticeQueuedAt(eb, at),
        }))
        .where('status', 'in', getMessageSources('unanswered'))
        .where((eb) => buildOwnerFilter(eb, owner))
        .returningAll()
        .execute();

      return rows
        .map((row) => toMessageRecord(row))
        .toSorted((left, right) => left.sentAt - right.sentAt);
    },

    readPendingNotices: async (senderSession) => {
      const rows = await db
        .selectFrom('messages')
        .selectAll()
        .where('sender_session', '=', senderSession)
        .where('notice_queued_at', 'is not', null)
        .where('notice_delivered_at', 'is', null)
        .orderBy('notice_queued_at', 'asc')
        .orderBy(sql`rowid`, 'asc')
        .execute();

      return rows.map((row) => toMessageRecord(row));
    },

    updateNoticeDelivered: async (id, senderSession, at) => {
      const row = await db
        .updateTable('messages')
        .set({ notice_delivered_at: at })
        .where('id', '=', id)
        .where('sender_session', '=', senderSession)
        .where('notice_queued_at', 'is not', null)
        .where('notice_delivered_at', 'is', null)
        .returningAll()
        .executeTakeFirst();

      return row === undefined ? null : toMessageRecord(row);
    },

    updateMessageOwner: async (atcID, previous, next, others) => {
      await db
        .updateTable('messages')
        .set({ agent_session_id: next })
        .where((eb) => {
          const unstamped = eb.and([eb('atc_id', '=', atcID), eb('agent_session_id', 'is', null)]);

          if (previous === undefined) {
            return unstamped;
          }

          const onPrevious = eb('agent_session_id', '=', previous);
          const isMovable = eb('atc_id', 'not in', others);

          return eb.or([unstamped, eb.and([onPrevious, isMovable])]);
        })
        .execute();
    },
  };
}

function findSenderID(sender: MessageSender | undefined): string | null {
  if (sender?.kind === 'connector') {
    return sender.client;
  }

  return sender?.kind === 'session' ? sender.session : null;
}

function buildOwnerFilter(
  eb: ExpressionBuilder<StateStoreSchema, 'messages'>,
  owner: MessageOwner,
): Expression<SqlBool> {
  const byAtcID = eb('atc_id', '=', owner.atcID);

  return owner.agentSessionID === undefined
    ? byAtcID
    : eb.or([byAtcID, eb('agent_session_id', '=', owner.agentSessionID)]);
}

function toMessageRecord(row: Readonly<StateStoreSchema['messages']>): MessageRecord {
  return {
    id: toMessageID(row.id),
    atcID: toSessionID(row.atc_id),
    ...(row.agent_session_id === null
      ? {}
      : { agentSessionID: toAgentSessionID(row.agent_session_id) }),
    from: row.sender,
    ...buildMessageSender(row),
    text: row.text,
    status: row.status,
    sentAt: row.sent_at,
    ...(row.delivered_at === null ? {} : { deliveredAt: row.delivered_at }),
    ...(row.answered_at === null ? {} : { answeredAt: row.answered_at }),
    ...(row.answer === null ? {} : { answer: row.answer }),
    ...(row.unanswered_at === null ? {} : { unansweredAt: row.unanswered_at }),
    ...(row.unanswered_reason === null ? {} : { unansweredReason: row.unanswered_reason }),
    ...(row.turn_id === null ? {} : { turn: row.turn_id }),
    ...(row.sender_session === null ? {} : { senderSession: toSessionID(row.sender_session) }),
    ...(row.notice_queued_at === null ? {} : { noticeQueuedAt: row.notice_queued_at }),
    ...(row.notice_delivered_at === null ? {} : { noticeDeliveredAt: row.notice_delivered_at }),
  };
}

function buildMessageSender(
  row: Readonly<StateStoreSchema['messages']>,
): { readonly sender: MessageSender } | Record<string, never> {
  const id = row.sender_id ?? undefined;

  const parsed = MESSAGE_SENDER_SCHEMA.safeParse({
    kind: row.sender_kind,
    name: row.sender,
    ...(row.sender_kind === 'connector' ? { client: id } : {}),
    ...(row.sender_kind === 'session' ? { session: id } : {}),
  });

  return parsed.success ? { sender: parsed.data } : {};
}

// No session waits on the outcome of a message without a sender session, so it gets no answer notice.
function buildNoticeQueuedAt(
  eb: ExpressionBuilder<StateStoreSchema, 'messages'>,
  at: number,
): Expression<number | null> {
  // oxlint-disable-next-line promise/prefer-await-to-then -- Kysely's CASE builder names its branch method then; it returns no promise
  return eb.case().when('sender_session', 'is not', null).then(at).end();
}
