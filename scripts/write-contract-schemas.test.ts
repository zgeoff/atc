import { expect, test } from 'bun:test';
import {
  DAEMON_CONTRACT,
  DAEMON_EVENT_SCHEMA,
  FLEET_CONTRACT,
  LOCAL_FLEET_CONTRACT,
} from '@atcx/contract';
import { cloneMirrorContract } from '@atcx/contract/clone-mirror';
import { z } from 'zod';
import { collectContractSchemas } from './write-contract-schemas';

test('#collectContractSchemas records both fleet contracts under their own prefixes', () => {
  const methods = Object.keys(
    collectContractSchemas({
      DAEMON_CONTRACT,
      DAEMON_EVENT_SCHEMA,
      FLEET_CONTRACT,
      LOCAL_FLEET_CONTRACT,
    }).procedures,
  );

  expect(methods).toIncludeAllMembers([
    'session.spawn',
    'fleet:session.spawn',
    'fleet:daemons.list',
    'fleet-local:session.spawn',
  ]);
});

test('#collectContractSchemas records daemons.list for the gateway contract alone', () => {
  const methods = Object.keys(
    collectContractSchemas({
      DAEMON_CONTRACT,
      DAEMON_EVENT_SCHEMA,
      FLEET_CONTRACT,
      LOCAL_FLEET_CONTRACT,
    }).procedures,
  );

  expect(methods).not.toContain('fleet-local:daemons.list');
});

test('#collectContractSchemas records no fleet procedure for a release that has no fleet contract', () => {
  const methods = Object.keys(
    collectContractSchemas({
      DAEMON_CONTRACT,
      DAEMON_EVENT_SCHEMA,
    }).procedures,
  );

  expect(methods.filter((method) => method.includes(':'))).toStrictEqual([]);
});

test('#collectContractSchemas records the fleet spawn input with a required idempotency key', () => {
  const input = collectContractSchemas({
    DAEMON_CONTRACT,
    DAEMON_EVENT_SCHEMA,
    FLEET_CONTRACT,
    LOCAL_FLEET_CONTRACT,
  }).procedures['fleet:session.spawn']?.input;

  expect(input).toMatchObject({ required: expect.arrayContaining(['idempotencyKey']) });
});

test('#collectContractSchemas records the gateway session id of the fleet spawn answer as a string', () => {
  const output = collectContractSchemas({
    DAEMON_CONTRACT,
    DAEMON_EVENT_SCHEMA,
    FLEET_CONTRACT,
    LOCAL_FLEET_CONTRACT,
  }).procedures['fleet:session.spawn']?.output;

  expect(output).toMatchObject({
    properties: { session: { properties: { id: { type: 'string' } } } },
  });
});

test('#collectContractSchemas records the entry schema of the agents answer for each daemon name', () => {
  const output = collectContractSchemas({
    DAEMON_CONTRACT,
    DAEMON_EVENT_SCHEMA,
    FLEET_CONTRACT,
    LOCAL_FLEET_CONTRACT,
  }).procedures['fleet:agents.list']?.output;

  expect(output).toMatchObject({
    properties: { daemons: { additionalProperties: { anyOf: expect.any(Array) } } },
  });
});

test('#collectContractSchemas records the clone mirror procedure under its own prefix', () => {
  const procedures = collectContractSchemas(
    { DAEMON_CONTRACT, DAEMON_EVENT_SCHEMA },
    { cloneMirrorContract },
  ).procedures;

  expect(procedures['clone-mirror:fetch']?.input).toMatchObject({
    required: ['url', 'ref'],
  });
});

test('#collectContractSchemas records no clone mirror procedure when no entry is passed', () => {
  const methods = Object.keys(
    collectContractSchemas({ DAEMON_CONTRACT, DAEMON_EVENT_SCHEMA }).procedures,
  );

  expect(methods.filter((method) => method.startsWith('clone-mirror:'))).toStrictEqual([]);
});

test.each([
  [
    'a release built on oRPC 1',
    { inputSchema: z.object({ cwd: z.string() }), outputSchema: z.object({}) },
  ],
  [
    'a release built on oRPC 2',
    { inputSchemas: [z.object({ cwd: z.string() })], outputSchemas: [z.object({})] },
  ],
])('#collectContractSchemas records the input schema of %s', (_label, definition) => {
  const procedures = collectContractSchemas({
    DAEMON_CONTRACT: { session: { spawn: { '~orpc': definition } } },
    DAEMON_EVENT_SCHEMA,
  }).procedures;

  expect(procedures['session.spawn']?.input).toMatchObject({
    properties: { cwd: { type: 'string' } },
    required: ['cwd'],
  });
});

test.each([
  ['inputSchemas', { inputSchemas: [z.object({}), z.object({})], outputSchemas: [z.object({})] }],
  ['outputSchemas', { inputSchemas: [z.object({})], outputSchemas: [z.object({}), z.object({})] }],
])('#collectContractSchemas throws on a procedure that stacks %s, naming it', (key, definition) => {
  const collect = () =>
    collectContractSchemas({
      DAEMON_CONTRACT: { session: { spawn: { '~orpc': definition } } },
      DAEMON_EVENT_SCHEMA,
    });

  expect(collect).toThrowWithMessage(Error, new RegExp(`^session\\.spawn stacks 2 ${key}`, 'u'));
});

test.each([
  ['oRPC 1', 'yields'],
  ['oRPC 2', 'yieldSchema'],
])('#collectContractSchemas records the item schema of a stream built on %s', (_label, key) => {
  const stream = {
    '~standard': { [Symbol('details')]: { [key]: z.object({ cursor: z.string() }) } },
  };

  const procedures = collectContractSchemas({
    DAEMON_CONTRACT: { events: { stream: { '~orpc': { outputSchemas: [stream] } } } },
    DAEMON_EVENT_SCHEMA,
  }).procedures;

  expect(procedures['events.stream']?.output).toMatchObject({
    properties: { cursor: { type: 'string' } },
  });
});

test('#collectContractSchemas records the item schema of the fleet event stream', () => {
  const output = collectContractSchemas({
    DAEMON_CONTRACT,
    DAEMON_EVENT_SCHEMA,
    FLEET_CONTRACT,
  }).procedures['fleet:events.stream']?.output;

  expect(output).toMatchObject({ anyOf: expect.any(Array) });
});
