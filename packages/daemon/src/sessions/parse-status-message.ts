import type { ReportedState, StatusMessage, StatusRecord } from './types';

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

  const pairs = collectPairs(body);

  if (pairs === null) {
    return null;
  }

  const state = pairs.get('state');
  const id = parseID(pairs.get('id'));
  const title = parseText(pairs.get('title'), MAX_ENCODED_TITLE_BYTES, MAX_DECODED_TITLE_BYTES);
  const message = parseText(pairs.get('msg'), MAX_ENCODED_MESSAGE_BYTES, MAX_DECODED_MESSAGE_BYTES);

  // A report that breaks a limit or carries text that does not decode is refused whole, a clear
  // included.
  if (state === undefined || id === null || title === undefined || message === undefined) {
    return null;
  }

  if (state === 'clear') {
    return { kind: 'clear', id };
  }

  if (!isReportedState(state)) {
    return null;
  }

  const app = parseApp(pairs.get('app'));

  if (app === undefined) {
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

// Skips a malformed pair and returns null for a key over the limit, which refuses the report.
function collectPairs(body: string): Map<string, string> | null {
  const pairs = new Map<string, string>();

  for (const pair of body.split(':')) {
    const separator = pair.indexOf('=');

    if (separator === -1) {
      continue;
    }

    const key = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();

    if (!KEY_PATTERN.test(key) || !VALUE_PATTERN.test(value)) {
      continue;
    }

    if (key.length > MAX_KEY_BYTES) {
      return null;
    }

    pairs.set(key, value);
  }

  return pairs;
}

const MAX_ID_SEGMENTS = 8;
const MAX_ID_BYTES = 128;
const NAME_PATTERN = /^[\w.+-]{1,32}$/u;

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
    segments.every((segment) => NAME_PATTERN.test(segment));

  return isValid ? path : null;
}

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

  if (value.length > maxEncodedBytes || !isBase64(value)) {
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

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/u;

// Padding is optional, but a padded value must be a whole number of 4-character groups.
function isBase64(value: string): boolean {
  if (!BASE64_PATTERN.test(value)) {
    return false;
  }

  const digitCount = value.replaceAll('=', '').length;

  return digitCount % 4 !== 1 && (digitCount === value.length || value.length % 4 === 0);
}

const REPORTED_STATES = new Set(['idle', 'working', 'done', 'blocked', 'error']);

function isReportedState(value: string): value is ReportedState {
  return REPORTED_STATES.has(value);
}

const MAX_APP_BYTES = 32;

// An app name over its limit refuses the report whole, like any other limit; a name outside the
// grammar counts as absent, and the report stands. Undefined means refused, and null means no app.
function parseApp(value: string | undefined): string | null | undefined {
  if (value === undefined) {
    return null;
  }

  if (value.length > MAX_APP_BYTES) {
    return undefined;
  }

  return NAME_PATTERN.test(value) ? value : null;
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
