import { expect, test } from 'bun:test';
import { buildMockMirrorSession } from '../test-utils/build-mock-mirror-session';
import { createStatusReporter } from './create-status-reporter';

function setupTest(isSupported: boolean) {
  const written: string[] = [];
  const sessions = [buildMockMirrorSession({ id: 's1', name: 'one', state: 'working' })];

  const reporter = createStatusReporter({
    write: (chunk) => {
      written.push(chunk);
    },
    isSupported: () => isSupported,
    readSessions: () => sessions,
  });

  return { reporter, written, sessions };
}

test('#report sends nothing to a terminal that did not answer the query', () => {
  const ctx = setupTest(false);

  ctx.reporter.report();

  expect(ctx.written).toStrictEqual([]);
});

test('#report sends the root and the session record once, and nothing for an unchanged fleet', () => {
  const ctx = setupTest(true);

  ctx.reporter.report();
  ctx.reporter.report();

  expect([ctx.written.length, ctx.written[0]?.split('\u001B]7501;')]).toStrictEqual([
    1,
    [
      '',
      expect.stringMatching(/^state=working:app=atc:msg=/u),
      expect.stringMatching(/^state=working:app=atc:id=[0-9a-f]{10}:title=/u),
    ],
  ]);
});

test('#report sends the changed record when a session changes state', () => {
  const ctx = setupTest(true);

  ctx.reporter.report();

  const [session] = ctx.sessions;

  if (session !== undefined) {
    session.state = 'done';
  }

  ctx.reporter.report();

  expect(ctx.written.at(-1)).toStartWith('\u001B]7501;state=done:app=atc:msg=');
});

test('#clear removes every record, once', () => {
  const ctx = setupTest(true);

  ctx.reporter.report();
  ctx.reporter.clear();
  ctx.reporter.clear();

  expect(ctx.written.slice(1)).toStrictEqual(['\u001B]7501;state=clear\u001B\\']);
});

test('#clear writes nothing before any report', () => {
  const ctx = setupTest(true);

  ctx.reporter.clear();

  expect(ctx.written).toStrictEqual([]);
});
