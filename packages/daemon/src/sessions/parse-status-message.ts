import type { ReportedState, StatusMessage, StatusRecord } from './types';

export const MAX_SEQUENCE_BYTES = 4096;
const MAX_ENCODED_TITLE_BYTES = 256;
const MAX_DECODED_TITLE_BYTES = 192;
const MAX_ENCODED_MESSAGE_BYTES = 2732;
const MAX_DECODED_MESSAGE_BYTES = 2048;

// Parses the body of an OSC 7501 sequence, the text after `7501;`. Returns null for a message
// that the protocol refuses, so the caller ignores it.
export function parseStatusMessage(body: string): StatusMessage | null {
  if (body === '?') {
    return { kind: 'query' };
  }

  if (Buffer.byteLength(body, 'utf8') > MAX_SEQUENCE_BYTES) {
    return null;
  }

  const pairs = collectPairs(body);
  const state = pairs.get('state');
  const id = parseID(pairs.get('id'));

  if (state === undefined || id === null) {
    return null;
  }

  if (state === 'clear') {
    return { kind: 'clear', id };
  }

  if (!isReportedState(state)) {
    return null;
  }

  const app = parseApp(pairs.get('app'));
  const title = parseText(pairs.get('title'), MAX_ENCODED_TITLE_BYTES, MAX_DECODED_TITLE_BYTES);
  const message = parseText(pairs.get('msg'), MAX_ENCODED_MESSAGE_BYTES, MAX_DECODED_MESSAGE_BYTES);

  if (app === undefined || title === undefined || message === undefined) {
    return null;
  }

  const hasKind = state === 'blocked';
  const hasProgress = state === 'working' || state === 'blocked';

  const record: StatusRecord = {
    state,
    id,
    kind: hasKind ? parseKind(pairs.get('kind')) : null,
    progress: hasProgress ? parseProgress(pairs.get('progress')) : null,
    app,
    title,
    message,
  };

  return { kind: 'report', record };
}

const MAX_KEY_BYTES = 16;
const KEY_PATTERN = /^[a-z]+$/u;
const VALUE_PATTERN = /^[\w.,+/=-]*$/u;

function collectPairs(body: string): Map<string, string> {
  const pairs = new Map<string, string>();

  for (const pair of body.split(':')) {
    const separator = pair.indexOf('=');

    if (separator === -1) {
      continue;
    }

    const key = pair.slice(0, separator);
    const value = pair.slice(separator + 1);

    if (!KEY_PATTERN.test(key) || key.length > MAX_KEY_BYTES || !VALUE_PATTERN.test(value)) {
      continue;
    }

    pairs.set(key, value);
  }

  return pairs;
}

const MAX_ID_SEGMENT_BYTES = 32;
const MAX_ID_SEGMENTS = 8;
const MAX_ID_BYTES = 128;

// An id names a record. A report with a bad id is refused whole, since reading it as the root
// record would overwrite the agent's own.
function parseID(value: string | undefined): string | null {
  if (value === undefined) {
    return '';
  }

  const path = value.startsWith('/') ? value.slice(1) : value;
  const segments = path.split('/');

  const isValid =
    path !== '' &&
    value.length <= MAX_ID_BYTES &&
    segments.length <= MAX_ID_SEGMENTS &&
    segments.every((segment) => segment !== '' && segment.length <= MAX_ID_SEGMENT_BYTES);

  return isValid ? path : null;
}

const REPORTED_STATES = new Set(['idle', 'working', 'done', 'blocked', 'error']);

function isReportedState(value: string): value is ReportedState {
  return REPORTED_STATES.has(value);
}

const MAX_APP_BYTES = 32;

// Returns undefined for a value the protocol refuses, and null for no value.
function parseApp(value: string | undefined): string | null | undefined {
  if (value === undefined || value === '') {
    return null;
  }

  return value.length <= MAX_APP_BYTES ? value : undefined;
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/u;

// A control character, or a line or paragraph separator.
const CONTROL_PATTERN = /[\p{Cc}\p{Zl}\p{Zp}]/u;

// Bidi overrides, isolates, zero-width characters and the other invisible formatting characters.
const INVISIBLE_PATTERN = /\p{Cf}/gu;

// Decodes base64 UTF-8 that the program sends. Returns undefined for text the protocol refuses,
// and null for no text. The text is untrusted: it reaches the MCP readers and the outer
// terminal, so it holds no control character, and invisible formatting characters are removed.
function parseText(
  value: string | undefined,
  maxEncodedBytes: number,
  maxDecodedBytes: number,
): string | null | undefined {
  if (value === undefined || value === '') {
    return null;
  }

  if (
    value.length > maxEncodedBytes ||
    !BASE64_PATTERN.test(value) ||
    value.replaceAll('=', '').length % 4 === 1
  ) {
    return undefined;
  }

  const bytes = Buffer.from(value, 'base64');

  if (bytes.byteLength > maxDecodedBytes) {
    return undefined;
  }

  let decoded: string;

  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }

  if (CONTROL_PATTERN.test(decoded)) {
    return undefined;
  }

  const text = decoded.replaceAll(INVISIBLE_PATTERN, '');

  return text === '' ? null : text;
}

function parseKind(value: string | undefined): StatusRecord['kind'] {
  if (value === 'permission' || value === 'question' || value === 'auth') {
    return value;
  }

  return null;
}

function parseProgress(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,3}$/u.test(value)) {
    return null;
  }

  const progress = Number(value);

  return progress <= 100 ? progress : null;
}
