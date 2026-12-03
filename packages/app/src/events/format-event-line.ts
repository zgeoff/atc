import { match } from 'ts-pattern';
import { findEventSession } from './find-event-session';
import { findEventSessionID } from './find-event-session-id';
import { findEventString } from './find-event-string';
import { isEventRecord } from './is-event-record';
import type { EventLineOptions, EventLineState, EventRecord } from './types';

const HIDDEN_EVENTS: ReadonlySet<string> = new Set([
  'SessionOutput',
  'SessionResized',
  'SessionDesync',
]);

const EVENT_COLUMN_WIDTH = 10;
const NAME_COLUMN_WIDTH = 17;

export function formatEventLine(
  event: EventRecord,
  state: EventLineState,
  now: Date,
  options: EventLineOptions,
): string | undefined {
  const ev = findEventString(event, 'ev');

  if (ev === undefined || HIDDEN_EVENTS.has(ev)) {
    return undefined;
  }

  const sessionID = pickSessionID(event, state);
  const sessionName = getSessionName(event, state, sessionID);

  const text = [
    formatClock(now),
    formatEventName(ev).padEnd(EVENT_COLUMN_WIDTH),
    sessionName.padEnd(NAME_COLUMN_WIDTH),
    formatTail(ev, event),
  ]
    .join(' ')
    .replaceAll(/\r\n|\p{Cc}/gu, ' ')
    .trimEnd();

  const cut = options.width === undefined ? text : cutToWidth(text, options.width);

  return options.color ? renderColoredLine(cut, ev, event) : cut;
}

function pickSessionID(event: EventRecord, state: EventLineState): string | undefined {
  const request = findEventString(event, 'request');
  const requestSession = request === undefined ? undefined : state.requests.get(request);

  return findEventSessionID(event) ?? requestSession;
}

function getSessionName(
  event: EventRecord,
  state: EventLineState,
  sessionID: string | undefined,
): string {
  if (sessionID === undefined) {
    return '';
  }

  const session = findEventSession(event);
  const inlineName = session && findEventString(session, 'name');

  return inlineName ?? state.names.get(sessionID) ?? sessionID;
}

function formatClock(now: Date): string {
  return [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function formatEventName(ev: string): string {
  return match(ev)
    .with('PermissionRequested', 'PermissionResolved', () => 'permission')
    .with('InboxMessage', 'InboxNotice', 'InboxClosed', () => 'inbox')
    .with('SessionNote', 'SessionReport', () => 'report')
    .otherwise(() => ev.replace(/^Session/u, '').toLowerCase());
}

const WORD_COLUMN_WIDTH = 8;

function formatTail(ev: string, event: EventRecord): string {
  const session = findEventSession(event);

  return match(ev)
    .with('SessionAdded', 'SessionState', () => {
      const state = session && findEventString(session, 'state');
      const lastMsg = session && findEventString(session, 'lastMsg');

      return `${formatStateName(state ?? '').padEnd(WORD_COLUMN_WIDTH)} ${lastMsg ?? ''}`;
    })
    .with('SessionRenamed', () => `-> ${getEventText(event, 'name')}`)
    .with(
      'PermissionRequested',
      () => `${'asks'.padEnd(WORD_COLUMN_WIDTH)} ${getEventText(event, 'message')}`,
    )
    .with('PermissionResolved', () => getEventText(event, 'decision'))
    .with(
      'SessionNote',
      'SessionReport',
      () =>
        `${getEventText(event, 'kind').padEnd(WORD_COLUMN_WIDTH)} ${getEventText(event, 'text')}`,
    )
    .with('SessionMessage', () => {
      const answer = findEventString(event, 'answerPreview');

      return answer === undefined
        ? `from ${getSenderName(event)}: ${getEventText(event, 'textPreview')}`
        : `answered: ${answer}`;
    })
    .with('InboxMessage', () => `from ${getSenderName(event)}: ${getEventText(event, 'text')}`)
    .with('InboxNotice', () =>
      getEventText(event, 'status') === 'answered'
        ? `answered: ${getEventText(event, 'answer')}`
        : `unanswered (${getEventText(event, 'reason')})`,
    )
    .with('InboxClosed', () => `closed (${getEventText(event, 'reason')})`)
    .otherwise(() => '');
}

function formatStateName(state: string): string {
  return state === 'blocked' ? 'needs_you' : state;
}

function getEventText(event: EventRecord, key: string): string {
  return findEventString(event, key) ?? '';
}

function getSenderName(event: EventRecord): string {
  const sender = event['sender'];
  const senderName = isEventRecord(sender) ? findEventString(sender, 'name') : undefined;

  return senderName ?? formatParty(event['from']);
}

function formatParty(from: unknown): string {
  if (typeof from === 'string') {
    return from;
  }

  if (!isEventRecord(from)) {
    return '';
  }

  return (
    findEventString(from, 'name') ??
    findEventString(from, 'session') ??
    findEventString(from, 'client') ??
    findEventString(from, 'kind') ??
    'unknown'
  );
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function cutToWidth(text: string, width: number): string {
  const segments = Array.from(GRAPHEME_SEGMENTER.segment(text), (part) => part.segment);

  return segments.slice(0, width).join('');
}

const YELLOW = '\u001B[33m';
const DIM = '\u001B[2m';
const RESET = '\u001B[0m';

function renderColoredLine(line: string, ev: string, event: EventRecord): string {
  const session = findEventSession(event);
  const state = session && findEventString(session, 'state');
  const isStateEvent = ev === 'SessionState' || ev === 'SessionAdded';

  if (
    ev === 'PermissionRequested' ||
    (isStateEvent && formatStateName(state ?? '') === 'needs_you')
  ) {
    return `${YELLOW}${line}${RESET}`;
  }

  if (isStateEvent && state === 'exited') {
    return `${DIM}${line}${RESET}`;
  }

  return line;
}
