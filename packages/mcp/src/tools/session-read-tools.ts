import { z } from 'zod';
import { SESSION_ENTRY, SESSION_ENTRY_PROPERTIES, SESSION_RECORD } from './session-entry';
import { SESSION_ID_BASE } from './session-input';
import { TOOL_ANNOTATIONS } from './tool-annotations';
import type { MCPToolDefinition } from './types';
import { WAIT_MS } from './wait-ms';

const SESSION_GET_INPUT: Readonly<Record<string, unknown>> = z.toJSONSchema(
  SESSION_ID_BASE.extend({
    turn: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "The number of the turn to read, from 1, the session's first turn; omit to read the latest turn",
      ),
  }).strict(),
  { io: 'input' },
);

const SESSION_READ_INPUT: Readonly<Record<string, unknown>> = z.toJSONSchema(
  SESSION_ID_BASE.extend({
    cursor: z
      .string()
      .optional()
      .describe(
        'The cursor a previous atc_transcript_read returned; omit to read from the start of the conversation',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe('Most rows to return; defaults to 50'),
    detail: z
      .enum(['summary', 'full'])
      .optional()
      .describe(
        "summary returns each message's text cut to 16 KiB, with each tool use summarised. full returns every message whole, with the tool uses, the tool results, the thinking and the subagents' conversations. Defaults to summary. A cursor from one detail is refused by the other.",
      ),
  }).strict(),
  { io: 'input' },
);

const SESSION_EXPORT_INPUT: Readonly<Record<string, unknown>> = z.toJSONSchema(
  SESSION_ID_BASE.extend({
    cursor: z
      .string()
      .optional()
      .describe(
        'The cursor the previous atc_session_export call returned; omit to take a new archive of the log and read its first chunk',
      ),
  }).strict(),
  { io: 'input' },
);

const EVENTS_READ_INPUT: Readonly<Record<string, unknown>> = z.toJSONSchema(
  z.strictObject({
    session: z
      .string()
      .optional()
      .describe(
        "An atc session id; limits the read to that session's events. On one daemon a cursor stays valid across filtered and unfiltered reads; under the gateway a cursor holds only for the session filter it was read under, and another filter refuses it with bad_args",
      ),
    cursor: z
      .string()
      .optional()
      .describe(
        'The cursor a previous atc_events_read returned; omit to get the most recent events',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe('Most events to return; defaults to 50'),
    waitMs: WAIT_MS.describe(
      'How long to wait for a new event when none is pending, in milliseconds; defaults to 0, capped at 30000. Keep it short.',
    ),
    previewOnly: z
      .boolean()
      .optional()
      .describe(
        'true returns each note and each answer as its 600-character preview instead of its full text; defaults to false',
      ),
  }),
  { io: 'input' },
);

const EVENTS_OUTPUT: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    events: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          cursor: {
            type: 'string',
            description: 'the cursor at this event; pass it to read on from after the event',
          },
          at: { type: 'number', description: 'when the event happened, in epoch milliseconds' },
          session: {
            type: 'string',
            description:
              'the atc session id the event belongs to; empty on a daemon-restarted event, which belongs to no session',
          },
          name: {
            type: ['string', 'null'],
            description: "the session's current name; null when atc no longer lists the session",
          },
          kind: {
            type: 'string',
            description: 'the event kind; the tool description lists them',
          },
          detail: {
            type: ['string', 'null'],
            description:
              "the event's detail, at most 600 characters; for a note or a message-answered event, the preview of its text or answer; null when the event has none",
          },
          message: {
            type: 'string',
            description: 'on a message or notice event, the message id, for atc_message_get',
          },
          label: { type: 'string', description: "on a note, the note's label" },
          result: {
            type: 'object',
            description:
              "on a daemon-restarted event, the restart's result: its exit code, the new daemon's pid and build, how many sessions it restored of how many, each failed session with its reason, the sessions it interrupted mid-turn, and the error that stopped it, or null",
          },
          turn: {
            type: 'number',
            description:
              "on a turn.ended event, the turn's number; a session numbers its turns from 1",
          },
          end: {
            type: 'object',
            description:
              "on a turn.ended event, how the turn ended: kind done (a terminal's agent stopped and waits), result (with result, the agent's final reply, output, the value its output schema asked for, and usage, its tokens, list price and duration) or failed (with reason, such as stopped, process_lost or host_unavailable (its host could not start it, so no agent ran), detail and usage, or null)",
          },
          text: {
            type: 'string',
            description:
              'on a note, the text atc stored; on a message-answered event, the answer atc stored; each cut at 64 KiB; absent with previewOnly or textError',
          },
          complete: {
            type: 'boolean',
            description:
              'false: atc kept only the preview of this note or answer, and text holds it. A text cut at 64 KiB reads true',
          },
          textError: {
            type: 'string',
            description:
              'the text of the note or answer did not load: its read failed, or the 10 seconds every text read on the page shares ran out; detail holds the preview',
          },
        },
        required: ['cursor', 'at', 'session', 'name', 'kind', 'detail'],
      },
    },
    cursor: {
      type: 'string',
      description: 'the cursor after the last event on the page; pass it on the next call',
    },
    more: {
      type: 'boolean',
      description:
        'true when events after this page wait to be read, so read again at once; a read without a cursor never counts the older events it skipped',
    },
    unavailable: {
      type: 'array',
      items: { type: 'string' },
      description:
        'under the gateway, daemons that did not answer; each keeps its place in the cursor',
    },
    started: {
      type: 'array',
      items: { type: 'string' },
      description:
        'under the gateway, daemons that joined the cursor on this call, read from their latest events',
    },
    truncated: {
      type: 'array',
      items: { type: 'string' },
      description: 'under the gateway, those of the started daemons with older events left unread',
    },
  },
  required: ['events', 'cursor', 'more'],
};

const SESSION_GET_ENTRY: Readonly<Record<string, unknown>> = {
  ...SESSION_ENTRY,
  description: 'the entry atc_sessions_list shows',
  properties: {
    ...SESSION_ENTRY_PROPERTIES,
    agentSessionID: {
      type: 'string',
      description:
        'the id the agent CLI gives the conversation, which resumes it; absent until the agent reports it',
    },
    lastAttachedAt: {
      type: 'number',
      description: 'when a terminal last attached to the session, in epoch milliseconds',
    },
    lifecycle: {
      type: 'object',
      description:
        "the wanted and actual state of the session's host, harness and attachment. When harness is exited, endConfirmed is false if atc did not see the agent exit, such as after a host stopped answering, so the process may still run on the host and the session may be resumable; it is true for an exit atc saw, and absent while the harness is running or suspended",
      properties: {
        desired: {
          type: 'string',
          description:
            'what the operator asked for: run, sleep or stop; a later daemon may add a value',
        },
        harness: {
          type: 'string',
          description:
            'the state of the agent process: running, suspended or exited; a later daemon may add a value',
        },
        endConfirmed: {
          type: 'boolean',
          description:
            'present only when harness is exited: false while atc has not seen the agent exit, so the process may still run on the host; true for an exit atc saw. Absent on a daemon that predates it',
        },
      },
    },
  },
};

const SESSION_GET_OUTPUT: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    session: SESSION_GET_ENTRY,
    prompt: {
      type: ['string', 'null'],
      description: 'the prompt the session was spawned with; null without one',
    },
    lastActivityAt: {
      type: 'number',
      description:
        'when atc last recorded an event for the session, else when it was created, in epoch milliseconds',
    },
    pending: {
      type: ['object', 'null'],
      description:
        'while the session is blocked, { message } with the agent\'s notification text, such as "Claude needs your permission"; never a menu\'s options; else null',
      properties: { message: { type: 'string' } },
    },
    result: {
      type: ['string', 'null'],
      description:
        'the final reply of the latest turn that ended with a reply, whatever turn the call asks for; a later turn that failed leaves it as it was; null before one',
    },
    turn: {
      type: ['object', 'null'],
      description:
        "the turn the call asks for by number, else the session's latest turn: its number, state (running, queued or ended) and end, shaped as the end of an atc_events_read turn.ended event and null until the turn ends, so the asked turn's own reply is end.result when end.kind is result; null when the session holds no turn with that number, before the first turn and when the agent reports no turns",
    },
    sessionRecord: {
      ...SESSION_RECORD,
      type: ['object', 'null'],
      description: 'the scope atc recorded for the session; null when it holds none',
    },
  },
  required: ['session'],
};

const SESSION_EXPORT_OUTPUT: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    data: {
      type: 'string',
      description: 'this chunk of the archive, in base64; join the decoded chunks in order',
    },
    offset: {
      type: 'number',
      description: "where this chunk starts in the archive, in bytes of the archive's size",
    },
    size: {
      type: 'number',
      description: "the archive's whole size in bytes, which stays the same across its chunks",
    },
    cursor: {
      type: ['string', 'null'],
      description: 'the cursor of the next chunk; null on the last chunk',
    },
  },
  required: ['data', 'offset', 'size', 'cursor'],
};

const TRANSCRIPT_OUTPUT: Readonly<Record<string, unknown>> = {
  type: 'object',
  properties: {
    rows: {
      type: 'array',
      description: 'the messages on this page, oldest first',
      items: {
        type: 'object',
        properties: {
          role: { type: 'string', description: 'user or assistant' },
          text: { type: 'string', description: "the message's text" },
          tools: {
            type: 'array',
            description:
              'the tool uses in the message, each with its name and a summary of its input',
          },
          at: {
            type: ['number', 'null'],
            description:
              'when the message was written, in epoch milliseconds; null when the log holds no time',
          },
          thread: {
            type: 'string',
            description:
              "full detail only: main for the session's own conversation, else the id of the subagent that wrote the row",
          },
          blocks: {
            type: 'array',
            description:
              "full detail only, in place of text and tools: the row's parts in order, each with a type of text, thinking, tool_use (id, name, input as JSON text), tool_result (toolUseID, text, isError) or omitted (bytes, for a log line too long to return)",
          },
          truncated: {
            type: 'boolean',
            description:
              'full detail only: true when a part was cut to fit one response; atc_session_export holds the whole log',
          },
        },
      },
    },
    cursor: {
      type: 'string',
      description: 'the cursor after this page; pass it on the next call',
    },
    more: {
      type: 'boolean',
      description:
        'true when the page stopped at limit or at its size cap, even when the log ends there, and false when the page reached the end of the log first',
    },
  },
  required: ['rows', 'cursor'],
};

export const SESSION_READ_TOOLS: readonly MCPToolDefinition[] = [
  {
    name: 'atc_session_get',
    annotations: TOOL_ANNOTATIONS.readOnly,
    scope: 'read',
    description:
      'Read one session: its entry as atc_sessions_list shows it (lifecycle.endConfirmed is false when the harness is exited and atc did not see the agent exit, so the agent may still run on its host), the prompt it was spawned with, when atc last recorded activity for it, pending (an object with the agent\'s notification text while it is blocked, such as "Claude needs your permission"; never a menu\'s options), result, turn and sessionRecord (the scope atc recorded for it). Pass turn with the number of a turn, from 1, to read that turn; without it the call reads the latest turn, which can be one queued while an earlier turn still runs, so read an earlier turn by its number. atc_terminal_choose reads and answers the menu of a session, such as a permission prompt; a person answers a menu it cannot read in the TUI. result is the final reply of the latest turn that ended with a reply, whatever turn the call asks for. The reply of the asked turn is turn.end.result, present only once that turn ended with end.kind result; a running or queued turn has end null, and a failed turn has end.kind failed with its reason. turn is null for an agent that reports no turns, and for a number the session holds no turn for, which is not an error. An unknown session, or one a remote client cannot reach, is refused with no_such_session. A daemon too old to read a given turn refuses a call with turn as feature_missing, and the same call without turn still works.',
    inputSchema: SESSION_GET_INPUT,
    outputSchema: SESSION_GET_OUTPUT,
  },
  {
    name: 'atc_transcript_read',
    annotations: TOOL_ANNOTATIONS.readOnly,
    scope: 'read',
    fullDetailScope: 'transcript',
    description:
      "Read a session's conversation log a page at a time, oldest first. Detail summary, the default, returns user and assistant messages with tool uses summarised, for Claude and Claude-compatible agents only. Detail full needs the transcript scope and returns every message whole, with each tool use and its full input, each tool result, the thinking and the content of each edit or write, for every agent whose log atc can find; a subagent's conversation comes in the same read, and each row names its thread. A secret that the agent read or printed is in a full read. Pass the returned cursor to continue; more is true when the page stopped at limit or at its size cap, even when the log ends there, so a page with no rows ends the read. A summary cursor from before the session moved to a new log file reads the new log from its start, and a summary read skips a line over 1 MiB. A full read returns such a line as an omitted part, and a part too long for one response is cut and the row says truncated; atc_session_export holds the whole log. Other agents return unsupported, a session out of your reach returns no_such_session, and a cursor from another caller, another session or another daemon returns bad_args.",
    inputSchema: SESSION_READ_INPUT,
    outputSchema: TRANSCRIPT_OUTPUT,
  },
  {
    name: 'atc_session_export',
    annotations: TOOL_ANNOTATIONS.readOnly,
    scope: 'transcript',
    description:
      "Export a session's raw agent log files as one tar.gz archive, to keep: the agent's own log of the conversation, and for Claude the subagent logs and tool results beside it, and for other agents their session log. It holds nothing else of the agent's home. The first call, with no cursor, takes the archive and returns its first chunk; pass each returned cursor to read the next chunk, until the cursor is null, then join the decoded chunks in order. Later chunks come from the same archive, so a session that keeps writing changes nothing in it. A chunk is at most 700000 bytes of the archive, in base64. Use atc_transcript_read to read the conversation instead of keeping it. The archive holds whatever the agent read or printed, secrets included. Logs over 64 MiB fail with unsupported_operation and problem export_too_large, naming the size; a caller with two exports building, or exports that hold 512 MiB together, fails with problem export_busy or export_storage_full; an archive not read for 10 minutes is deleted, and its cursor returns bad_args. A new first call replaces your earlier archive of the same session. Other agents return unsupported, and a session out of your reach returns no_such_session.",
    inputSchema: SESSION_EXPORT_INPUT,
    outputSchema: SESSION_EXPORT_OUTPUT,
  },
  {
    name: 'atc_events_read',
    annotations: TOOL_ANNOTATIONS.readOnly,
    scope: 'read',
    description:
      "Read the fleet's event feed: the one call to catch up on session state changes, the notes sessions send, and the progress of messages you sent, oldest first. To wait on one message, use atc_message_get; for a session's conversation itself, use atc_transcript_read. It holds session events (started, working, blocked, done, error, ended), message events (message-queued, message-delivered, message-answered with the full answer, cut at 64 KiB, message-unanswered, each with the message id), answer notice events under the sending session (notice-queued, notice-delivered, with the message id), notes (note, with its label and full text, cut at 64 KiB), turn ends (turn.ended, once per turn, with the turn's number and its end) and daemon restarts (daemon-restarted, with the restart's result). Only a local caller reading the whole fleet gets daemon restarts: a remote client, a read under the gateway and a read limited to one session never do. Pass the returned cursor on the next call; more true means the page stopped early, so read again at once. Without a cursor it returns the latest events, and more never counts the older ones. waitMs holds the call until an event arrives, up to 30000; use it instead of polling. session limits the read to one session; previewOnly true returns 600-character previews of notes and answers instead. atc deletes events older than 30 days, except the newest event of each session. A partial read says so: complete false or textError on a note or an answer, and, under the gateway, unavailable, started or truncated, with their meanings in the output schema.",
    inputSchema: EVENTS_READ_INPUT,
    outputSchema: EVENTS_OUTPUT,
  },
];
