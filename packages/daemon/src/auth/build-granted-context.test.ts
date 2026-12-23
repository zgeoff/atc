import { expect, mock, test } from 'bun:test';
import { buildMockPublishedRecord } from '@atc/protocol/test-utils/build-mock-published-record';
import { buildMockSessionDescriptor } from '@atc/protocol/test-utils/build-mock-session-descriptor';
import type { AgentSessionID, GrantScope } from '@atcx/contract';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import type { DaemonContext } from '../types';
import { buildGrantedContext } from './build-granted-context';

test('it passes a spawn that grants held scopes and resumes an agent session in the subtree', () => {
  const ctx = buildStubDaemonContext({
    collectSessions: () => [
      buildMockSessionDescriptor({
        id: toSessionID('child'),
        agentSessionID: toAgentSessionID('conversation-child'),
      }),
    ],
    collectSubtree: () => new Set([toSessionID('child')]),
  });

  const granted = buildGrantedContext(
    ctx,
    toSessionID('holder'),
    {
      scopes: ['read', 'spawn'],
      grant: { target: 'box', targetIdentity: 'remote:a' },
      parent: toSessionID('parent'),
      spawner: null,
    },
    'session.spawn',
  );

  expect(() => {
    granted.requireGrantedSpawn({
      atcAccess: ['read'],
      resume: toAgentSessionID('conversation-child'),
      hasWorkspace: false,
      hasSkills: false,
      hasPullRequests: false,
      remote: true,
      hasSkillsOutsideRoots: false,
      hasPathWorkspace: false,
    });
  }).not.toThrow();
});

test.each<{
  label: string;
  held: readonly GrantScope[];
  atcAccess: readonly GrantScope[];
  resume: boolean | AgentSessionID;
  hasWorkspace: boolean;
}>([
  {
    label: 'a scope from a holder with none',
    held: [],
    atcAccess: ['read'],
    resume: false,
    hasWorkspace: false,
  },
  {
    label: 'more scopes than the holder holds',
    held: ['read', 'spawn'],
    atcAccess: ['read', 'kill'],
    resume: false,
    hasWorkspace: false,
  },
  {
    label: 'every scope from a holder with spawn alone',
    held: ['spawn'],
    atcAccess: ['read', 'message', 'spawn', 'kill'],
    resume: false,
    hasWorkspace: false,
  },
  {
    label: "a resume of the parent's agent session",
    held: ['spawn'],
    atcAccess: [],
    resume: toAgentSessionID('conversation-parent'),
    hasWorkspace: false,
  },
  {
    label: "a resume of a session's agent session outside the subtree",
    held: ['spawn'],
    atcAccess: [],
    resume: toAgentSessionID('conversation-stranger'),
    hasWorkspace: false,
  },
  {
    label: 'a resume of an agent session no session holds',
    held: ['spawn'],
    atcAccess: [],
    resume: toAgentSessionID('conversation-unknown'),
    hasWorkspace: false,
  },
  {
    label: 'a resume of the latest agent session',
    held: ['spawn'],
    atcAccess: [],
    resume: true,
    hasWorkspace: false,
  },
  {
    label: 'a workspace source',
    held: ['spawn'],
    atcAccess: [],
    resume: false,
    hasWorkspace: true,
  },
])('it refuses $label', (row) => {
  const ctx = buildStubDaemonContext({
    collectSessions: () => [
      buildMockSessionDescriptor({
        id: toSessionID('parent'),
        agentSessionID: toAgentSessionID('conversation-parent'),
      }),
      buildMockSessionDescriptor({
        id: toSessionID('child'),
        agentSessionID: toAgentSessionID('conversation-child'),
      }),
      buildMockSessionDescriptor({
        id: toSessionID('stranger'),
        agentSessionID: toAgentSessionID('conversation-stranger'),
      }),
    ],
    collectSubtree: () => new Set([toSessionID('child')]),
  });

  const granted = buildGrantedContext(
    ctx,
    toSessionID('holder'),
    {
      scopes: row.held,
      grant: { target: 'box', targetIdentity: 'remote:a' },
      parent: toSessionID('parent'),
      spawner: null,
    },
    'session.spawn',
  );

  expect(() => {
    granted.requireGrantedSpawn({
      atcAccess: row.atcAccess,
      resume: row.resume,
      hasWorkspace: row.hasWorkspace,
      hasSkills: false,
      hasPullRequests: false,
      remote: true,
      hasSkillsOutsideRoots: false,
      hasPathWorkspace: false,
    });
  }).toThrow(expect.objectContaining({ code: 'unauthorized' }));
});

test.each([
  { label: 'another target', requested: 'local' },
  { label: 'a target that differs only in case', requested: 'Box' },
])("it refuses a spawn to $label than the holder's own", (row) => {
  const granted = buildGrantedContext(
    buildStubDaemonContext(),
    toSessionID('holder'),
    {
      scopes: ['spawn'],
      grant: { target: 'box', targetIdentity: 'remote:a' },
      parent: null,
      spawner: null,
    },
    'session.spawn',
  );

  expect(() => granted.resolveSpawnTarget(row.requested)).toThrow(
    expect.objectContaining({ code: 'target_forbidden' }),
  );
});

test('it adds no pull request to a scope, without reaching the daemon', async () => {
  const updateSessionScope = mock<DaemonContext['updateSessionScope']>();
  const ctx = buildStubDaemonContext({ updateSessionScope });

  const granted = buildGrantedContext(
    ctx,
    toSessionID('holder'),
    {
      scopes: ['widen'],
      grant: { target: 'box', targetIdentity: 'remote:a' },
      parent: null,
      spawner: null,
    },
    'session.scope.add',
  );

  await expect(
    granted.updateSessionScope(toSessionID('child'), {
      worktrees: [],
      branches: [],
      pullRequests: [{ number: 12, repo: 'acme/site' }],
    }),
  ).rejects.toMatchObject({ code: 'unauthorized' });

  expect(updateSessionScope).not.toHaveBeenCalled();
});

test('it adds branches to the scope of a session in reach', async () => {
  const record = buildMockPublishedRecord({ session: 'child' });
  const ctx = buildStubDaemonContext({ updateSessionScope: () => Promise.resolve(record) });

  const granted = buildGrantedContext(
    ctx,
    toSessionID('holder'),
    {
      scopes: ['widen'],
      grant: { target: 'box', targetIdentity: 'remote:a' },
      parent: null,
      spawner: null,
    },
    'session.scope.add',
  );

  await expect(
    granted.updateSessionScope(toSessionID('child'), {
      worktrees: [],
      branches: [{ name: 'main' }],
      pullRequests: [],
    }),
  ).resolves.toStrictEqual(record);
});
