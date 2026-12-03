import type { MirrorSession, MirrorStatusRecord, WaitKind } from '../fleet/to-mirror-session';
import { hashSessionID } from './hash-session-id';

// What the TUI reports about one record: the root record has an empty id.
export interface FleetRecord {
  readonly id: string;
  readonly state: MirrorStatusRecord['state'];
  readonly kind: WaitKind | null;
  readonly progress: number | null;
  readonly title: string | null;
  readonly message: string | null;
}

const STATE_RANK: readonly MirrorStatusRecord['state'][] = ['blocked', 'error', 'working', 'done'];

// The root record shows the most urgent state in the fleet, and its message counts the sessions in
// that state. Each session adds a record of its own, with the records its agent reported nested
// under it. A session with no state the protocol has a word for adds none.
export function buildFleetRecords(sessions: readonly MirrorSession[]): FleetRecord[] {
  const children = sessions.flatMap((session) => collectSessionRecords(session));
  const shown = STATE_RANK.find((state) => sessions.some((session) => session.state === state));
  const state = shown ?? 'idle';
  const count = sessions.filter((session) => session.state === state).length;

  const root: FleetRecord = {
    id: '',
    state,
    kind: null,
    progress: null,
    title: null,
    message: formatCount(state, count),
  };

  return [root, ...children];
}

const MAX_SEGMENTS = 8;
const MAX_ID_BYTES = 128;
const MAX_TITLE_BYTES = 128;
const MAX_MESSAGE_BYTES = 512;

function collectSessionRecords(session: MirrorSession): FleetRecord[] {
  if (!isReported(session.state)) {
    return [];
  }

  const id = hashSessionID(session.id);

  const own: FleetRecord = {
    id,
    state: session.state,
    kind: session.state === 'blocked' ? session.kind : null,
    progress: session.state === 'working' || session.state === 'blocked' ? session.progress : null,
    title: cutText(session.name, MAX_TITLE_BYTES),
    message: cutText(session.lastMsg, MAX_MESSAGE_BYTES),
  };

  const nested = session.statusRecords
    .map((record) => ({
      ...record,
      id: `${id}/${record.id}`,
      title: cutText(record.title, MAX_TITLE_BYTES),
      message: cutText(record.message, MAX_MESSAGE_BYTES),
    }))
    .filter(
      (record) =>
        record.id.split('/').length <= MAX_SEGMENTS &&
        new TextEncoder().encode(record.id).byteLength <= MAX_ID_BYTES,
    );

  return [own, ...nested];
}

function isReported(state: MirrorSession['state']): state is MirrorStatusRecord['state'] {
  return (
    state === 'idle' ||
    state === 'working' ||
    state === 'blocked' ||
    state === 'done' ||
    state === 'error'
  );
}

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const INVISIBLE = /\p{Cf}/gu;

// A session's name and messages come from the agent, and the protocol refuses text with a control
// character, so each becomes a space.
function cutText(text: string | null, maxBytes: number): string | null {
  if (text === null) {
    return null;
  }

  const clean = text.replaceAll(CONTROL, ' ').replaceAll(INVISIBLE, '').trim();

  const encoder = new TextEncoder();

  let cut = '';
  let bytes = 0;

  for (const character of clean) {
    bytes += encoder.encode(character).byteLength;

    if (bytes > maxBytes) {
      break;
    }

    cut += character;
  }

  return cut === '' ? null : cut;
}

function formatCount(state: MirrorStatusRecord['state'], count: number): string {
  const noun = count === 1 ? 'session' : 'sessions';

  if (state === 'blocked') {
    return `${count} ${noun} ${count === 1 ? 'needs' : 'need'} you`;
  }

  if (state === 'error') {
    return `${count} ${noun} failed`;
  }

  return `${count} ${noun} ${state}`;
}
