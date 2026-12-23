import { expect, mock, test } from 'bun:test';
import { toSessionID } from '@atcx/contract';
import type { SessionWatch } from '../sessions/create-session-output';
import { buildMockAgentEntry } from '../test-utils/build-mock-agent-entry';
import { buildMockAgentList } from '../test-utils/build-mock-agent-list';
import { buildMockTargetEntry } from '../test-utils/build-mock-target-entry';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import type { DaemonContext, OutputClient } from '../types';
import { buildScopedContext } from './build-scoped-context';
import { buildTargetAccessFromGrants } from './build-target-access-from-grants';
import { CONTEXT_MEMBER_SCOPES } from './context-member-scopes';

test("it gives a principal the daemon's own member for every member it does not narrow", () => {
  const ctx = buildStubDaemonContext();
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  const shared = Object.entries(CONTEXT_MEMBER_SCOPES)
    .filter(([, scope]) => scope !== 'narrowed')
    .map(([member]) => member);

  expect(shared).toSatisfyAll(
    (member: string) => Reflect.get(scoped, member) === Reflect.get(ctx, member),
  );
});

test('it gives a principal a member of its own for every member it narrows', () => {
  const ctx = buildStubDaemonContext();
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  const narrowed = Object.entries(CONTEXT_MEMBER_SCOPES)
    .filter(([, scope]) => scope === 'narrowed')
    .map(([member]) => member);

  expect(narrowed).toSatisfyAll(
    (member: string) => Reflect.get(scoped, member) !== Reflect.get(ctx, member),
  );
});

test('it leaves out a member the daemon leaves unset', () => {
  const { queueBytes: _, ...ctx } = buildStubDaemonContext();
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  expect(scoped).not.toContainKey('queueBytes');
});

test('it leaves out a member that the scope table does not list', () => {
  const ctx = { ...buildStubDaemonContext(), unlistedMember: () => 'daemon-only' };
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  expect(scoped).not.toContainKey('unlistedMember');
});

test('it reads no menu of a session outside the access', async () => {
  const ctx = buildStubDaemonContext({ canSeeSession: () => false });
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  await expect(scoped.readSessionMenu(toSessionID('s-hidden'))).resolves.toBe('missing');
});

test('it watches a session inside the access', async () => {
  const ctx = buildStubDaemonContext({
    watchSession: () => Promise.resolve({ cols: 80, rows: 24, seq: 3, replay: 'build passed' }),
  });

  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  await expect(
    scoped.watchSession({ sendOutput: mock<OutputClient['sendOutput']>() }, toSessionID('s-1')),
  ).resolves.toStrictEqual({ cols: 80, rows: 24, seq: 3, replay: 'build passed' });
});

test('it watches no session outside the access, without reaching the daemon watch', async () => {
  const watchSession = mock<DaemonContext['watchSession']>();
  const ctx = buildStubDaemonContext({ canSeeSession: () => false, watchSession });
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  const watched = scoped.watchSession(
    { sendOutput: mock<OutputClient['sendOutput']>() },
    toSessionID('s-hidden'),
  );

  await expect(watched).resolves.toBe('missing');

  expect(watchSession).not.toHaveBeenCalled();
});

test('it refuses a watch whose session leaves the access while its replay is captured, and ends the watch', async () => {
  const reply = Promise.withResolvers<SessionWatch>();
  const canSeeSession = mock<DaemonContext['canSeeSession']>(() => true);
  const detachSession = mock<DaemonContext['detachSession']>();

  const ctx = buildStubDaemonContext({
    canSeeSession,
    watchSession: () => reply.promise,
    detachSession,
  });

  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');
  const client = { sendOutput: mock<OutputClient['sendOutput']>() };
  const watched = scoped.watchSession(client, toSessionID('s-parent'));

  canSeeSession.mockReturnValue(false);
  reply.resolve({ cols: 80, rows: 24, seq: 3, replay: 'sub-session output' });

  await expect(watched).resolves.toBe('missing');

  expect(detachSession).toHaveBeenCalledExactlyOnceWith(client, toSessionID('s-parent'));
});

test('it applies no menu choice in a session outside the access', async () => {
  const ctx = buildStubDaemonContext({ canSeeSession: () => false });
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  await expect(
    scoped.applySessionMenuChoice(toSessionID('s-hidden'), { menuToken: 'm-1', key: 'escape' }),
  ).resolves.toBe('missing');
});

test.each([
  [
    'a principal granted only local',
    [{ target: 'local', targetIdentity: 'test:local' }],
    ['local'],
  ],
  [
    'a principal granted both targets',
    [
      { target: 'local', targetIdentity: 'test:local' },
      { target: 'box', targetIdentity: 'test:box' },
    ],
    ['local', 'box'],
  ],
])('it lists %s only the spawn targets it may use', (_label, grants, expected) => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    collectAgents: () =>
      buildMockAgentList({
        agents: [buildMockAgentEntry({ spawnTargets: ['local', 'box'] })],
        targets: [buildMockTargetEntry({ id: 'local' }), buildMockTargetEntry({ id: 'box' })],
      }),
  });

  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants(grants), 'principal-a');

  expect(scoped.collectAgents().agents).toMatchObject([
    { id: 'claude', spawnTargets: expected, capabilities: { spawn: true } },
  ]);
});

test('it lists a target outside the access neither as a target nor as the default', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    collectAgents: () =>
      buildMockAgentList({
        targets: [buildMockTargetEntry({ id: 'local' }), buildMockTargetEntry({ id: 'box' })],
        spawnDefaults: { agent: 'claude', target: 'local' },
      }),
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'box', targetIdentity: 'test:box' }]),
    'principal-a',
  );

  const list = scoped.collectAgents();

  expect(list.targets.map((target) => target.id)).toStrictEqual(['box']);
  expect(list.spawnDefaults).toStrictEqual({ agent: 'claude', target: null });
});

test('it lists an agent as unable to spawn when the access holds none of its spawn targets', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    collectAgents: () =>
      buildMockAgentList({
        agents: [buildMockAgentEntry({ spawnTargets: ['local', 'box'] })],
        targets: [buildMockTargetEntry({ id: 'local' }), buildMockTargetEntry({ id: 'box' })],
      }),
  });

  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  expect(scoped.collectAgents().agents).toMatchObject([
    {
      id: 'claude',
      spawnTargets: [],
      capabilities: { spawn: false },
      spawnOptions: {
        model: { supported: true, available: false },
        effort: { supported: true, available: false },
        pluginDirs: { supported: true, available: false },
      },
    },
  ]);
});

test('it lists an agent as not headless when the access holds only its targets that run no headless turn', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    collectAgents: () =>
      buildMockAgentList({
        agents: [
          buildMockAgentEntry({
            spawnTargets: ['terminal', 'box'],
            capabilities: {
              spawn: true,
              headless: true,
              readTranscript: true,
              message: true,
              attach: true,
              screen: true,
              input: true,
            },
          }),
        ],
        targets: [
          buildMockTargetEntry({
            id: 'terminal',
            capabilities: {
              spawn: true,
              attach: true,
              input: true,
              resize: true,
              kill: true,
              transfer: true,
              run: true,
              headless: false,
              suspend: false,
              destroy: false,
              relay: false,
            },
          }),
          buildMockTargetEntry({ id: 'box' }),
        ],
      }),
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'terminal', targetIdentity: 'test:terminal' }]),
    'principal-a',
  );

  const [agent] = scoped.collectAgents().agents;

  expect({
    capabilities: agent?.capabilities,
    outputSchema: agent?.spawnOptions.outputSchema.available,
  }).toStrictEqual({
    capabilities: {
      spawn: true,
      headless: false,
      readTranscript: true,
      message: true,
      attach: true,
      screen: true,
      input: true,
    },
    outputSchema: false,
  });
});

test('it lists an agent as headless when the access holds one of its targets that runs headless turns', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    collectAgents: () =>
      buildMockAgentList({
        agents: [
          buildMockAgentEntry({
            spawnTargets: ['terminal', 'box'],
            capabilities: {
              spawn: true,
              headless: true,
              readTranscript: true,
              message: true,
              attach: true,
              screen: true,
              input: true,
            },
          }),
        ],
        targets: [
          buildMockTargetEntry({
            id: 'terminal',
            capabilities: {
              spawn: true,
              attach: true,
              input: true,
              resize: true,
              kill: true,
              transfer: true,
              run: true,
              headless: false,
              suspend: false,
              destroy: false,
              relay: false,
            },
          }),
          buildMockTargetEntry({ id: 'box' }),
        ],
      }),
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'box', targetIdentity: 'test:box' }]),
    'principal-a',
  );

  const [agent] = scoped.collectAgents().agents;

  expect({
    capabilities: agent?.capabilities,
    outputSchema: agent?.spawnOptions.outputSchema.available,
  }).toStrictEqual({
    capabilities: {
      spawn: true,
      headless: true,
      readTranscript: true,
      message: true,
      attach: true,
      screen: true,
      input: true,
    },
    outputSchema: true,
  });
});

test('it lists an agent as spawnable without plugin folders when the access holds only a remote target', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    collectAgents: () =>
      buildMockAgentList({
        agents: [buildMockAgentEntry({ spawnTargets: ['local', 'box'] })],
        targets: [
          buildMockTargetEntry({ id: 'local', remote: false }),
          buildMockTargetEntry({ id: 'box', remote: true }),
        ],
      }),
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'box', targetIdentity: 'test:box' }]),
    'principal-a',
  );

  expect(scoped.collectAgents().agents).toMatchObject([
    {
      spawnTargets: ['box'],
      capabilities: { spawn: true },
      spawnOptions: {
        model: { supported: true, available: true },
        effort: { supported: true, available: true },
        pluginDirs: { supported: true, available: false },
      },
    },
  ]);
});

test('it lists the targets the daemon could not read to the access only when they name a target it may use', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    collectAgents: () =>
      buildMockAgentList({
        targetErrors: [
          { scope: 'target', target: 'local', problem: 'unknown provider' },
          { scope: 'target', target: 'box', problem: 'unknown provider' },
          { scope: 'config', problem: 'config_malformed', path: '/home/owner/config', detail: 'x' },
        ],
      }),
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'box', targetIdentity: 'test:box' }]),
    'principal-a',
  );

  expect(scoped.collectAgents().targetErrors).toStrictEqual([
    { scope: 'target', target: 'box', problem: 'unknown provider' },
  ]);
});

test('it refuses a spawn on a requested target outside the access, without reaching the daemon', () => {
  const resolveSpawnTarget = mock<DaemonContext['resolveSpawnTarget']>(
    (requested) => requested ?? 'local',
  );

  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    resolveSpawnTarget,
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'local', targetIdentity: 'test:local' }]),
    'principal-a',
  );

  expect(() => scoped.resolveSpawnTarget('box')).toThrow(
    expect.objectContaining({ code: 'target_forbidden', data: { target: 'box' } }),
  );

  expect(resolveSpawnTarget).not.toHaveBeenCalled();
});

test('it refuses a spawn whose default target lies outside the access', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    resolveSpawnTarget: () => 'box',
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'local', targetIdentity: 'test:local' }]),
    'principal-a',
  );

  expect(() => scoped.resolveSpawnTarget(undefined)).toThrow(
    expect.objectContaining({ code: 'target_forbidden', data: { target: 'box' } }),
  );
});

test('it resolves a spawn target inside the access to the daemon choice', () => {
  const ctx = buildStubDaemonContext({
    findTargetIdentity: (target) => `test:${target}`,
    resolveSpawnTarget: (requested) => requested ?? 'local',
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([{ target: 'local', targetIdentity: 'test:local' }]),
    'principal-a',
  );

  expect(scoped.resolveSpawnTarget(undefined)).toBe('local');
});

test('it reads no full log of a session outside the access, without reaching the daemon', async () => {
  const loadFullTranscript = mock(() => Promise.resolve('unsupported' as const));
  const ctx = buildStubDaemonContext({ canSeeSession: () => false, loadFullTranscript });
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  await expect(scoped.loadFullTranscript(toSessionID('s-hidden'), null, null, 50)).resolves.toBe(
    'missing',
  );

  expect(loadFullTranscript).not.toHaveBeenCalled();
});

test('it exports no log of a session outside the access, without reaching the daemon', async () => {
  const exportSessionLog = mock(() => Promise.resolve('unsupported' as const));
  const ctx = buildStubDaemonContext({ canSeeSession: () => false, exportSessionLog });
  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  await expect(scoped.exportSessionLog(toSessionID('s-hidden'), null, null)).resolves.toBe(
    'missing',
  );

  expect(exportSessionLog).not.toHaveBeenCalled();
});

test('it gives a principal no full log of a session that it did not spawn', async () => {
  const loadFullTranscript = mock(() => Promise.resolve('unsupported' as const));

  const ctx = buildStubDaemonContext({
    canSeeSession: () => true,
    isSpawnedByPrincipal: () => false,
    loadFullTranscript,
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([]),
    'principal-a',
    'service:ledger',
  );

  await expect(scoped.loadFullTranscript(toSessionID('s-1'), null, null, 50)).resolves.toBe(
    'missing',
  );

  expect(loadFullTranscript).not.toHaveBeenCalled();
});

test('it gives a principal no export of a session that it did not spawn', async () => {
  const ctx = buildStubDaemonContext({
    canSeeSession: () => true,
    isSpawnedByPrincipal: () => false,
    exportSessionLog: mock(() => Promise.resolve('unsupported' as const)),
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([]),
    'principal-a',
    'service:ledger',
  );

  await expect(scoped.exportSessionLog(toSessionID('s-1'), null, null)).resolves.toBe('missing');
});

test('it gives a principal the full log of a session that it spawned, bound to its own caller key', async () => {
  const loadFullTranscript = mock(() => Promise.resolve('unsupported' as const));

  const ctx = buildStubDaemonContext({
    canSeeSession: () => true,
    isSpawnedByPrincipal: (_id, principal) => principal === 'service:ledger',
    loadFullTranscript,
  });

  const scoped = buildScopedContext(
    ctx,
    buildTargetAccessFromGrants([]),
    'principal-a',
    'service:ledger',
  );

  await scoped.loadFullTranscript(toSessionID('s-1'), null, null, 50);

  expect(loadFullTranscript).toHaveBeenCalledWith(
    toSessionID('s-1'),
    'principal-a|service:ledger',
    null,
    50,
  );
});

test('it answers missing when the caller loses the session while the log is read', async () => {
  let visible = true;

  const ctx = buildStubDaemonContext({
    canSeeSession: () => visible,
    loadFullTranscript: () => {
      visible = false;

      return Promise.resolve({ rows: [], cursor: 'c', more: false });
    },
  });

  const scoped = buildScopedContext(ctx, buildTargetAccessFromGrants([]), 'principal-a');

  await expect(scoped.loadFullTranscript(toSessionID('s-1'), null, null, 50)).resolves.toBe(
    'missing',
  );
});

test('it refuses a spawn on a remote target that names a skill outside its skillsRoots, as unauthorized', () => {
  const scoped = buildScopedContext(
    buildStubDaemonContext(),
    buildTargetAccessFromGrants([{ target: 'box', targetIdentity: 'test:box' }]),
    'principal-a',
  );

  expect(() => {
    scoped.requireGrantedSpawn({
      atcAccess: [],
      resume: false,
      hasWorkspace: false,
      hasSkills: true,
      hasPullRequests: false,
      remote: true,
      hasSkillsOutsideRoots: true,
      hasPathWorkspace: false,
    });
  }).toThrow(expect.objectContaining({ code: 'unauthorized' }));
});

test('it takes skills on a spawn on a target on the daemon machine', () => {
  const scoped = buildScopedContext(
    buildStubDaemonContext(),
    buildTargetAccessFromGrants([{ target: 'local', targetIdentity: 'test:local' }]),
    'principal-a',
  );

  expect(() => {
    scoped.requireGrantedSpawn({
      atcAccess: [],
      resume: false,
      hasWorkspace: false,
      hasSkills: true,
      hasPullRequests: false,
      remote: false,
      hasSkillsOutsideRoots: true,
      hasPathWorkspace: false,
    });
  }).not.toThrow();
});
