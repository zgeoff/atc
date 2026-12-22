import { expect, test } from 'bun:test';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { isResumableByPrincipal } from './is-resumable-by-principal';

test.each([
  [
    'whose log its own session holds',
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:ledger',
        agentSessionID: toAgentSessionID('moved'),
        logAgentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
  [
    'that its own session moved to',
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:ledger',
        agentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
  [
    'that a sub-session of its own session holds',
    [
      {
        id: toSessionID('s-1'),
        target: 'local',
        targetIdentity: 'local-pty:test',
        parent: null,
        spawner: null,
        spawnerPrincipal: 'service:ledger',
      },
      {
        id: toSessionID('s-2'),
        parent: toSessionID('s-1'),
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        agentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
  [
    "whose log its own session holds beside another principal's",
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:ledger',
        logAgentSessionID: toAgentSessionID('wanted'),
      },
      {
        id: toSessionID('s-2'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:audit',
        logAgentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
])('it lets a principal resume an agent session %s', (_label, sessions) => {
  expect(
    isResumableByPrincipal(
      sessions,
      {
        agentSessionID: toAgentSessionID('wanted'),
        target: 'local',
        targetIdentity: 'local-pty:test',
      },
      'service:ledger',
    ),
  ).toBeTrue();
});

test.each([
  [
    'that no session holds',
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:ledger',
        agentSessionID: toAgentSessionID('moved'),
      },
    ],
  ],
  [
    'that another principal holds',
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:audit',
        agentSessionID: toAgentSessionID('wanted'),
        logAgentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
  [
    "that another principal's session moved on from",
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:audit',
        agentSessionID: toAgentSessionID('moved'),
        logAgentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
  [
    "that the owner's session holds",
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        agentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
  [
    'that its own session holds on another target',
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'box',
        targetIdentity: 'remote:a',
        spawner: null,
        spawnerPrincipal: 'service:ledger',
        logAgentSessionID: toAgentSessionID('wanted'),
      },
    ],
  ],
  [
    'that another principal holds and its own session moved to',
    [
      {
        id: toSessionID('s-1'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:audit',
        logAgentSessionID: toAgentSessionID('wanted'),
      },
      {
        id: toSessionID('s-2'),
        parent: null,
        target: 'local',
        targetIdentity: 'local-pty:test',
        spawner: null,
        spawnerPrincipal: 'service:ledger',
        agentSessionID: toAgentSessionID('wanted'),
        logAgentSessionID: toAgentSessionID('moved'),
      },
    ],
  ],
])('it refuses a principal an agent session %s', (_label, sessions) => {
  expect(
    isResumableByPrincipal(
      sessions,
      {
        agentSessionID: toAgentSessionID('wanted'),
        target: 'local',
        targetIdentity: 'local-pty:test',
      },
      'service:ledger',
    ),
  ).toBeFalse();
});
