import { expect, test } from 'bun:test';
import { PROCEDURE_TRAITS } from '@atc/protocol';
import { GRANTED_METHOD_SCOPES } from './granted-method-scopes';

test('it opens no owner-only method to a session with atc access', () => {
  const opened = Object.keys(GRANTED_METHOD_SCOPES).filter(
    (method) => PROCEDURE_TRAITS.get(method)?.access === 'owner',
  );

  expect(opened).toStrictEqual([]);
});

test('it names only methods the daemon serves', () => {
  const unknown = Object.keys(GRANTED_METHOD_SCOPES).filter(
    (method) => !PROCEDURE_TRAITS.has(method),
  );

  expect(unknown).toStrictEqual([]);
});

test('it closes the methods that read the daemon host or the whole fleet', () => {
  expect(Object.keys(GRANTED_METHOD_SCOPES)).not.toIncludeAnyMembers([
    'dirs.list',
    'sources.list',
    'sources.interpret',
    'sources.complete',
    'git.probe',
    'fleet.list',
    'session.input',
    'session.attach',
    'session.tap',
    'permission.respond',
  ]);
});

test.each(['session.readFull', 'session.export'])(
  'it opens %s only to a session that holds the transcript scope',
  (method) => {
    expect(Reflect.get(GRANTED_METHOD_SCOPES, method)).toBe('transcript');
  },
);

test('it opens an addition to a session scope only to a session that holds the widen scope', () => {
  expect(Reflect.get(GRANTED_METHOD_SCOPES, 'session.scope.add')).toBe('widen');
});

test('it keeps the summary read under the read scope', () => {
  expect(Reflect.get(GRANTED_METHOD_SCOPES, 'session.read')).toBe('read');
});
