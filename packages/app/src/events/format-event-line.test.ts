import { expect, test } from 'bun:test';
import { buildEventLineState } from './build-event-line-state';
import { formatEventLine } from './format-event-line';
import type { EventLineOptions, EventRecord } from './types';
import { updateEventLineState } from './update-event-line-state';

function setupTest() {
  const state = buildEventLineState();

  const now = new Date(2026, 0, 5, 14, 2, 11);

  return {
    state,
    buildSession: (overrides: Record<string, unknown> = {}) => ({
      id: 's-quay',
      name: 'quay-setup',
      state: 'idle',
      lastMsg: 'turn done',
      lastDetail: 'secret detail',
      ...overrides,
    }),
    run: (event: EventRecord, options?: EventLineOptions) => {
      const line = formatEventLine(event, state, now, options ?? { color: false });

      updateEventLineState(state, event);

      return line;
    },
  };
}

test('it formats an added session with its state and last message', () => {
  const ctx = setupTest();

  expect(ctx.run({ ev: 'SessionAdded', session: ctx.buildSession() })).toBe(
    '14:02:11 added      quay-setup        idle     turn done',
  );
});

test('it never prints the last detail', () => {
  const ctx = setupTest();

  expect(ctx.run({ ev: 'SessionState', session: ctx.buildSession() })).not.toContain('secret');
});

test.each([
  ['SessionAttached', 'attached'],
  ['SessionDetached', 'detached'],
])('it formats %s as the name alone', (ev, label) => {
  const ctx = setupTest();

  expect(ctx.run({ ev, session: ctx.buildSession() })).toBe(`14:02:11 ${label}   quay-setup`);
});

test('it formats a removed session by its remembered name', () => {
  const ctx = setupTest();

  ctx.run({ ev: 'SessionAdded', session: ctx.buildSession() });

  expect(ctx.run({ ev: 'SessionRemoved', sessionID: 's-quay' })).toBe(
    '14:02:11 removed    quay-setup',
  );
});

test('it falls back to the raw id when the name is unknown', () => {
  const ctx = setupTest();

  expect(ctx.run({ ev: 'SessionRemoved', sessionID: 's-unknown' })).toBe(
    '14:02:11 removed    s-unknown',
  );
});

test('it shows the old name on a rename and the new name afterwards', () => {
  const ctx = setupTest();

  ctx.run({ ev: 'SessionAdded', session: ctx.buildSession() });

  expect(
    ctx.run({ ev: 'SessionRenamed', sessionID: 's-quay', name: 'quay-fix', namedBy: 'user' }),
  ).toBe('14:02:11 renamed    quay-setup        -> quay-fix');

  expect(ctx.run({ ev: 'SessionAttached', sessionID: 's-quay' })).toBe(
    '14:02:11 attached   quay-fix',
  );
});

test('it resolves a permission by the session of its request', () => {
  const ctx = setupTest();

  ctx.run({ ev: 'SessionAdded', session: ctx.buildSession() });

  expect(
    ctx.run({
      ev: 'PermissionRequested',
      request: 'r-1',
      sessionID: 's-quay',
      message: 'Allow Bash: ls?',
      respondable: true,
    }),
  ).toBe('14:02:11 permission quay-setup        asks     Allow Bash: ls?');

  expect(ctx.run({ ev: 'PermissionResolved', request: 'r-1', decision: 'allowed' })).toBe(
    '14:02:11 permission quay-setup        allowed',
  );
});

test('it formats a note with its kind and text', () => {
  const ctx = setupTest();

  expect(
    ctx.run({
      ev: 'SessionNote',
      sessionID: 's-quay',
      kind: 'cause',
      text: 'Counter never resets',
    }),
  ).toBe('14:02:11 note       s-quay            cause    Counter never resets');
});

test('it formats a message from its sender name', () => {
  const ctx = setupTest();

  expect(
    ctx.run({
      ev: 'SessionMessage',
      sessionID: 's-quay',
      from: 's-other',
      sender: { kind: 'session', session: 's-other', name: 'pane-fix' },
      textPreview: 'Can you restart?',
    }),
  ).toBe('14:02:11 message    s-quay            from pane-fix: Can you restart?');
});

test('it formats an answered message by its answer preview', () => {
  const ctx = setupTest();

  expect(
    ctx.run({
      ev: 'SessionMessage',
      sessionID: 's-quay',
      from: 's-other',
      textPreview: 'Can you restart?',
      answerPreview: 'Restarted',
    }),
  ).toBe('14:02:11 message    s-quay            answered: Restarted');
});

test('it formats inbox messages, notices and closures', () => {
  const ctx = setupTest();

  expect(ctx.run({ ev: 'InboxMessage', sessionID: 's-quay', from: 'owner', text: 'Hello' })).toBe(
    '14:02:11 inbox      s-quay            from owner: Hello',
  );

  expect(
    ctx.run({ ev: 'InboxNotice', sessionID: 's-quay', status: 'answered', answer: 'Done' }),
  ).toBe('14:02:11 inbox      s-quay            answered: Done');

  expect(ctx.run({ ev: 'InboxClosed', sessionID: 's-quay', reason: 'replaced' })).toBe(
    '14:02:11 inbox      s-quay            closed (replaced)',
  );
});

test.each(['SessionOutput', 'SessionReplay', 'SessionResized', 'SessionDesync'])(
  'it hides %s',
  (ev) => {
    const ctx = setupTest();

    expect(ctx.run({ ev, sessionID: 's-quay' })).toBeUndefined();
  },
);

test('it formats an unknown event by its lowercased name and session', () => {
  const ctx = setupTest();

  expect(ctx.run({ ev: 'DaemonRestarted' })).toBe('14:02:11 daemonrestarted');

  expect(ctx.run({ ev: 'SessionWobbled', session: ctx.buildSession() })).toBe(
    '14:02:11 wobbled    quay-setup',
  );
});

test('it flattens newlines in a tail into spaces', () => {
  const ctx = setupTest();

  expect(
    ctx.run({
      ev: 'SessionNote',
      sessionID: 's-quay',
      kind: 'cause',
      text: 'one\ntwo\r\nthree',
    }),
  ).toContain('one two three');
});

test('it cuts the line to the width', () => {
  const ctx = setupTest();

  expect(
    ctx.run({ ev: 'SessionAdded', session: ctx.buildSession() }, { color: false, width: 21 }),
  ).toBe('14:02:11 added      q');
});

test('it cuts a coloured line by its visible characters', () => {
  const ctx = setupTest();

  expect(
    ctx.run(
      { ev: 'SessionState', session: ctx.buildSession({ state: 'blocked' }) },
      { color: true, width: 10 },
    ),
  ).toBe('\u001B[33m14:02:11 s\u001B[0m');
});

test('it colours blocked states and permission requests yellow and exited states dim', () => {
  const ctx = setupTest();
  const color = { color: true };

  expect(
    ctx.run({ ev: 'SessionState', session: ctx.buildSession({ state: 'blocked' }) }, color),
  ).toStartWith('\u001B[33m');

  expect(
    ctx.run(
      { ev: 'PermissionRequested', request: 'r-2', sessionID: 's-quay', message: 'ok?' },
      color,
    ),
  ).toStartWith('\u001B[33m');

  expect(
    ctx.run({ ev: 'SessionState', session: ctx.buildSession({ state: 'exited' }) }, color),
  ).toStartWith('\u001B[2m');
});

test('it adds no escapes when colour is off', () => {
  const ctx = setupTest();

  expect(
    ctx.run({ ev: 'SessionState', session: ctx.buildSession({ state: 'blocked' }) }),
  ).not.toContain('\u001B');
});
