import { expect, test } from 'bun:test';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { ignoreRejection } from '@zgeoff/std';
import { buildStubDaemonRequests } from './build-stub-daemon-requests';

test('it collects the params of every request sent under a method in the order they were sent', () => {
  const daemon = buildStubDaemonRequests({ countReactions: () => 0 });

  ignoreRejection(
    daemon.sendRequest('sources.list', { source: 'dirs' }),
    'the test leaves this request without an answer',
  );

  ignoreRejection(
    daemon.sendRequest('agents.list'),
    'the test leaves this request without an answer',
  );

  ignoreRejection(
    daemon.sendRequest('sources.list', { source: 'git' }),
    'the test leaves this request without an answer',
  );

  expect(daemon.collectSent('sources.list')).toStrictEqual([{ source: 'dirs' }, { source: 'git' }]);
});

test('it answers the latest request waiting under the method', async () => {
  const seen: string[] = [];
  const daemon = buildStubDaemonRequests({ countReactions: () => seen.length });

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('sources.list', { source: 'git' });

      seen.push('git');
    })(),
    'the test checks what each answered request leaves in the list',
  );

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('sources.list', { source: 'dirs' });

      seen.push('dirs');
    })(),
    'the test checks what each answered request leaves in the list',
  );

  await daemon.answer('sources.list', {});

  expect(seen).toStrictEqual(['dirs']);
});

test('it refuses the latest request waiting under the method with the error', async () => {
  const seen: unknown[] = [];
  const daemon = buildStubDaemonRequests({ countReactions: () => seen.length });

  const sendSourcesList = async (source: string) => {
    try {
      await daemon.sendRequest('sources.list', { source });

      seen.push(`${source} answered`);
    } catch (error) {
      seen.push({ refused: source, error });
    }
  };

  ignoreRejection(sendSourcesList('git'), 'sendSourcesList records a refusal in the list');
  ignoreRejection(sendSourcesList('dirs'), 'sendSourcesList records a refusal in the list');

  const error = new Error('gh is not signed in');

  await daemon.refuse('sources.list', error);

  expect(seen).toStrictEqual([{ refused: 'dirs', error }]);
});

test('it answers the oldest request waiting under the method', async () => {
  const seen: string[] = [];
  const daemon = buildStubDaemonRequests({ countReactions: () => seen.length });

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('sources.list', { source: 'git' });

      seen.push('git');
    })(),
    'the test checks what each answered request leaves in the list',
  );

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('sources.list', { source: 'dirs' });

      seen.push('dirs');
    })(),
    'the test checks what each answered request leaves in the list',
  );

  await daemon.answerOldest('sources.list', {});

  expect(seen).toStrictEqual(['git']);
});

test('it skips a request it already answered', async () => {
  const seen: string[] = [];
  const daemon = buildStubDaemonRequests({ countReactions: () => seen.length });

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('sources.list', { source: 'git' });

      seen.push('git');
    })(),
    'the test checks what each answered request leaves in the list',
  );

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('sources.list', { source: 'dirs' });

      seen.push('dirs');
    })(),
    'the test checks what each answered request leaves in the list',
  );

  await daemon.answer('sources.list', {});
  await daemon.answer('sources.list', {});

  expect(seen).toStrictEqual(['dirs', 'git']);
});

test('it waits for a request under the method to be sent before it answers', async () => {
  const seen: unknown[] = [];
  const daemon = buildStubDaemonRequests({ countReactions: () => seen.length });
  const answering = daemon.answer('agents.list', { targets: [] });

  ignoreRejection(
    (async () => {
      const answer = await daemon.sendRequest('agents.list');

      seen.push(answer);
    })(),
    'the test checks what each answered request leaves in the list',
  );

  await answering;

  expect(seen).toStrictEqual([{ targets: [] }]);
});

test('it counts another request the client sends as its reaction to an answer', async () => {
  const daemon = buildStubDaemonRequests({ countReactions: () => 0 });

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('agents.list');
      await daemon.sendRequest('sources.list');
    })(),
    'the test checks what each answered request leaves in the list',
  );

  await daemon.answer('agents.list', {});

  expect(daemon.collectSent('sources.list')).toStrictEqual([{}]);
});

test('it resolves an answer only once the client has reacted to it', async () => {
  let reactions = 0;
  const daemon = buildStubDaemonRequests({ countReactions: () => reactions });

  ignoreRejection(
    (async () => {
      await daemon.sendRequest('agents.list');

      setImmediate(() => {
        reactions += 1;
      });
    })(),
    'the test checks what each answered request leaves in the list',
  );

  await daemon.answer('agents.list', {});

  expect(reactions).toBe(1);
});

test('it rejects an answer when no request under the method is sent before the wait ends', async () => {
  const clock = buildStubClock(0);

  const daemon = buildStubDaemonRequests({
    countReactions: () => 0,
    timeoutMs: 50,
    now: clock.now,
    wait: (delayMs) => {
      clock.advance(delayMs);

      return Promise.resolve();
    },
  });

  ignoreRejection(
    daemon.sendRequest('sources.list'),
    'the test leaves this request without an answer',
  );

  await expect(daemon.answer('agents.list', {})).rejects.toThrowWithMessage(
    Error,
    'timed out after 50 ms: no agents.list request is waiting for an answer',
  );
});

test('it rejects an answer the client never reacts to before the wait ends', async () => {
  const clock = buildStubClock(0);

  const daemon = buildStubDaemonRequests({
    countReactions: () => 0,
    timeoutMs: 50,
    now: clock.now,
    wait: (delayMs) => {
      clock.advance(delayMs);

      return Promise.resolve();
    },
  });

  ignoreRejection(
    daemon.sendRequest('agents.list'),
    'the test leaves this request without an answer',
  );

  await expect(daemon.answer('agents.list', {})).rejects.toThrowWithMessage(
    Error,
    'timed out after 50 ms: nothing reacted to the agents.list answer',
  );
});
