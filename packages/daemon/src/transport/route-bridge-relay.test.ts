import { expect, mock, test } from 'bun:test';
import type { HarnessRelay } from '@atc/plugin-api';
import { buildStubHarnessRelay } from '../test-utils/build-stub-harness-relay';
import { routeBridgeRelay } from './route-bridge-relay';

test('it opens the client protocol on a first line that is a peer message, which sees that line', () => {
  const stub = buildStubHarnessRelay();
  const lines: string[] = [];
  const openBridge = mock(() => {});

  routeBridgeRelay(stub.relay, {
    openStore: () => false,
    openBridge,
    openClient: (relay: HarnessRelay) => {
      relay.onLine((line) => {
        lines.push(line);
      });
    },
  });

  stub.sendRawLine('{"id":"m-1","kind":"request","json":{"url":"/daemon/hello"}}');
  stub.sendRawLine('{"id":"m-2","kind":"request","json":{"url":"/session/list"}}');

  expect(openBridge).not.toHaveBeenCalled();

  expect(lines).toStrictEqual([
    '{"id":"m-1","kind":"request","json":{"url":"/daemon/hello"}}',
    '{"id":"m-2","kind":"request","json":{"url":"/session/list"}}',
  ]);
});

test('it opens the session bridge on any other first line, which sees that line', () => {
  const stub = buildStubHarnessRelay();
  const lines: string[] = [];
  const openClient = mock(() => {});

  routeBridgeRelay(stub.relay, {
    openStore: () => false,
    openBridge: (relay: HarnessRelay) => {
      relay.onLine((line) => {
        lines.push(line);
      });
    },
    openClient,
  });

  stub.sendLine({ version: 1, id: 'n-1', op: 'status.read' });

  expect(openClient).not.toHaveBeenCalled();
  expect(lines).toStrictEqual([JSON.stringify({ version: 1, id: 'n-1', op: 'status.read' })]);
});

test('it passes the end of a routed connection to the route that opened', () => {
  const stub = buildStubHarnessRelay();
  const onEnd = mock(() => {});

  routeBridgeRelay(stub.relay, {
    openStore: () => false,
    openBridge: (relay: HarnessRelay) => {
      relay.onEnd(onEnd);
    },
    openClient: () => {},
  });

  stub.sendLine({ version: 1, id: 'n-1', op: 'status.read' });
  stub.emitEnd();

  expect(onEnd).toHaveBeenCalledOnce();
});

test('it closes a connection that ends before its first line', () => {
  const stub = buildStubHarnessRelay();

  routeBridgeRelay(stub.relay, {
    openStore: () => false,
    openBridge: () => {},
    openClient: () => {},
  });

  stub.emitEnd();

  expect(stub.isClosed()).toBe(true);
});

test("it hands a session store's hello to the store, which sees only the lines after it", () => {
  const stub = buildStubHarnessRelay();
  const hellos: string[] = [];
  const lines: string[] = [];
  const openBridge = mock(() => {});
  const openClient = mock(() => {});

  routeBridgeRelay(stub.relay, {
    openStore: (firstLine, relay) => {
      hellos.push(firstLine);

      relay.onLine((line) => {
        lines.push(line);
      });

      return true;
    },
    openBridge,
    openClient,
  });

  stub.sendRawLine('{"kind":"pi-storage","session":"s_notes"}');
  stub.sendRawLine('1 end AAAA');

  expect({
    hellos,
    lines,
    bridge: openBridge.mock.calls.length,
    client: openClient.mock.calls.length,
  }).toStrictEqual({
    hellos: ['{"kind":"pi-storage","session":"s_notes"}'],
    lines: ['1 end AAAA'],
    bridge: 0,
    client: 0,
  });
});

test("it closes a store's connection once the guest has sent its last line", () => {
  const stub = buildStubHarnessRelay();

  routeBridgeRelay(stub.relay, {
    openStore: () => true,
    openBridge: () => {},
    openClient: () => {},
  });

  stub.sendRawLine('{"kind":"pi-storage","session":"s_notes"}');
  stub.emitEnd();

  expect(stub.isClosed()).toBe(true);
});
