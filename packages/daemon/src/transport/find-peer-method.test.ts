import { expect, test } from 'bun:test';
import { findPeerMethod } from './find-peer-method';

test('it finds the method a peer request asks for', () => {
  expect(findPeerMethod({ id: '1', kind: 'request', json: { url: '/session/auth/revoke' } })).toBe(
    'session.auth.revoke',
  );
});

test('it finds the method of a request whose url carries a query', () => {
  expect(findPeerMethod({ id: '1', kind: 'request', json: { url: '/daemon/hello?x=1' } })).toBe(
    'daemon.hello',
  );
});

test('it finds no method in a request to a path in another form', () => {
  expect(findPeerMethod({ id: '1', kind: 'request', json: { url: '/daemon/hello/' } })).toBeNull();
});

test('it finds no method in a cancel', () => {
  expect(findPeerMethod({ id: '1', kind: 'cancel' })).toBeNull();
});

test('it finds no method in a stream event', () => {
  expect(
    findPeerMethod({ id: '1', kind: 'event-stream', json: { event: 'message', data: {} } }),
  ).toBeNull();
});
