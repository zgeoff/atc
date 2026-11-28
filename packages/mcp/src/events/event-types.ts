export const EVENT_TYPES = [
  {
    name: 'session.needs_input',
    kinds: ['blocked', 'error'],
    description:
      "Fires when a session's agent waits on the owner, such as at a permission prompt, or when its turn fails. Read what it waits on, or how the turn failed, with atc_events_read from your last cursor.",
  },
  {
    name: 'session.turn_done',
    kinds: ['done'],
    description:
      "Fires when a session's agent finishes a turn. Read its events with atc_events_read from your last cursor.",
  },
  {
    name: 'session.ended',
    kinds: ['ended'],
    description:
      'Fires when a session ends. Read its events with atc_events_read from your last cursor.',
  },
  {
    name: 'session.note',
    kinds: ['note'],
    description:
      'Fires when a session sends a note, such as a progress report or a request for a decision. Read the note with atc_events_read from your last cursor.',
  },
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_INPUT_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as const;

export const EVENT_PAYLOAD_SCHEMA = {
  type: 'object',
  properties: {
    session: {
      type: 'string',
      description: 'the atc session id the event belongs to',
    },
  },
  required: ['session'],
  additionalProperties: false,
} as const;
