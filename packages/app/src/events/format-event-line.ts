import { match } from 'ts-pattern';
import { findEventSession } from './find-event-session';
import { findEventSessionID } from './find-event-session-id';
import { findEventString } from './find-event-string';
import { isEventRecord } from './is-event-record';
import type { EventLineOptions, EventLineState, EventRecord } from './types';

const HIDDEN_EVENTS: ReadonlySet<string> = new Set([
  'SessionOutput',
  'SessionReplay',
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
    .replaceAll(/\r?\n/gu, ' ')
    .trimEnd();

  const cut = options.width === undefined ? text : text.slice(0, options.width);

  return options.color ? paint(cut, ev, event) : cut;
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

  return state.names.get(sessionID) ?? inlineName ?? sessionID;
}

function formatClock(now: Date): string {
  return [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function formatEventName(ev: string): string {
  const name = ev.replace(/^Session/u, '');
  const group = /^(?<group>Permission|Inbox)/u.exec(name)?.groups?.['group'];

  return (group ?? name).toLowerCase();
}

const WORD_COLUMN_WIDTH = 8;

function formatTail(ev: string, event: EventRecord): string {
  const session = findEventSession(event);
  const text = (key: string): string => findEventString(event, key) ?? '';

  return match(ev)
    .with('SessionAdded', 'SessionState', () => {
      const state = session && findEventString(session, 'state');
      const lastMsg = session && findEventString(session, 'lastMsg');

      return `${(state ?? '').padEnd(WORD_COLUMN_WIDTH)} ${lastMsg ?? ''}`;
    })
    .with('SessionRenamed', () => `-> ${text('name')}`)
    .with('PermissionRequested', () => `${'asks'.padEnd(WORD_COLUMN_WIDTH)} ${text('message')}`)
    .with('PermissionResolved', () => text('decision'))
    .with('SessionNote', () => `${text('kind').padEnd(WORD_COLUMN_WIDTH)} ${text('text')}`)
    .with('SessionMessage', () => {
      const answer = findEventString(event, 'answerPreview');

      return answer === undefined
        ? `from ${getSenderName(event)}: ${text('textPreview')}`
        : `answered: ${answer}`;
    })
    .with('InboxMessage', () => `from ${getSenderName(event)}: ${text('text')}`)
    .with('InboxNotice', () =>
      text('status') === 'answered'
        ? `answered: ${text('answer')}`
        : `unanswered (${text('reason')})`,
    )
    .with('InboxClosed', () => `closed (${text('reason')})`)
    .otherwise(() => '');
}

function getSenderName(event: EventRecord): string {
  const sender = event['sender'];
  const senderName = isEventRecord(sender) ? findEventString(sender, 'name') : undefined;

  return senderName ?? findEventString(event, 'from') ?? '';
}

const YELLOW = '\u001B[33m';
const DIM = '\u001B[2m';
const RESET = '\u001B[0m';

function paint(line: string, ev: string, event: EventRecord): string {
  const session = findEventSession(event);
  const state = session && findEventString(session, 'state');

  if (
    ev === 'PermissionRequested' ||
    ((ev === 'SessionState' || ev === 'SessionAdded') && state === 'blocked')
  ) {
    return `${YELLOW}${line}${RESET}`;
  }

  if ((ev === 'SessionState' || ev === 'SessionAdded') && state === 'exited') {
    return `${DIM}${line}${RESET}`;
  }

  return line;
}
