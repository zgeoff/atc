import { expect, test } from 'bun:test';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import invariant from 'tiny-invariant';
import { buildMockAgentEntry } from '../test-utils/build-mock-agent-entry';
import { buildAgentList } from './build-agent-list';
import { parseSpawnOverrides } from './parse-spawn-overrides';

test('it accepts every model and effort value agents.list advertises as available', () => {
  const agents = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'claude',
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: 'claude',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [
                { value: 'best', resolvesTo: null },
                { value: 'opus', resolvesTo: null },
                { value: 'opus[1m]', resolvesTo: null },
              ],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: true,
              values: ['low', 'medium', 'high', 'xhigh', 'max'],
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
          },
        },
      }),
      buildMockAgentAdapter({
        id: 'grok',
        profile: {
          label: 'Grok',
          kind: 'grok',
          bin: 'grok',
          models: null,
          spawnOptions: {
            model: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
            effort: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
          },
        },
      }),
      buildMockAgentAdapter({
        id: 'zai',
        profile: {
          label: 'zai',
          kind: 'gateway',
          bin: 'claude',
          models: { opus: 'glm-4.6', haiku: 'glm-4.5' },
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [
                { value: 'opus', resolvesTo: 'glm-4.6' },
                { value: 'haiku', resolvesTo: 'glm-4.5' },
              ],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: true,
              values: ['low', 'high'],
              examples: [],
              default: null,
              backendEffect: 'unverified',
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  const advertised = agents.flatMap((agent) =>
    (['model', 'effort'] as const)
      .filter((name) => agent.spawnOptions[name].available)
      .flatMap((name) => {
        const option = agent.spawnOptions[name];

        return [...(option.values ?? []), ...option.examples.map((example) => example.value)].map(
          (value) => ({ agent, requested: { [name]: value } }),
        );
      }),
  );

  const parsed = advertised.map((entry) => parseSpawnOverrides(entry.agent, entry.requested));

  expect(parsed).toStrictEqual([
    { ok: true, overrides: { model: 'best' } },
    { ok: true, overrides: { model: 'opus' } },
    { ok: true, overrides: { model: 'opus[1m]' } },
    { ok: true, overrides: { effort: 'low' } },
    { ok: true, overrides: { effort: 'medium' } },
    { ok: true, overrides: { effort: 'high' } },
    { ok: true, overrides: { effort: 'xhigh' } },
    { ok: true, overrides: { effort: 'max' } },
    { ok: true, overrides: { model: 'opus' } },
    { ok: true, overrides: { model: 'haiku' } },
    { ok: true, overrides: { effort: 'low' } },
    { ok: true, overrides: { effort: 'high' } },
  ]);
});

test('it refuses as unsupported every option agents.list does not advertise as available', () => {
  const agents = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'grok',
        profile: {
          label: 'Grok',
          kind: 'grok',
          bin: 'grok',
          models: null,
          spawnOptions: {
            model: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
            effort: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
          },
        },
      }),
      buildMockAgentAdapter({
        id: 'codex',
        profile: {
          label: 'Codex',
          kind: 'codex',
          bin: 'codex',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  const refused = agents.flatMap((agent) =>
    (['model', 'effort'] as const)
      .filter((name) => !agent.spawnOptions[name].available)
      .map((name) => ({ id: agent.id, parsed: parseSpawnOverrides(agent, { [name]: 'high' }) })),
  );

  expect(refused).toStrictEqual([
    {
      id: 'grok',
      parsed: { ok: false, code: 'unsupported', message: "agent 'grok' takes no model" },
    },
    {
      id: 'grok',
      parsed: { ok: false, code: 'unsupported', message: "agent 'grok' takes no effort" },
    },
    {
      id: 'codex',
      parsed: { ok: false, code: 'unsupported', message: "agent 'codex' takes no effort" },
    },
  ]);
});

test('it refuses a model for a registered agent that is not installed', () => {
  const [claude] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'claude',
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: 'claude',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: true,
              values: ['low', 'medium', 'high', 'xhigh', 'max'],
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
          },
        },
      }),
    ],
    () => false,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(claude !== undefined, 'the agent list holds no claude entry');

  expect(parseSpawnOverrides(claude, { model: 'opus' })).toStrictEqual({
    ok: false,
    code: 'unsupported',
    message: "agent 'claude' is not installed on this host",
  });
});

test('it passes a full model name through as given', () => {
  const [claude] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'claude',
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: 'claude',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: true,
              values: ['low', 'medium', 'high', 'xhigh', 'max'],
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(claude !== undefined, 'the agent list holds no claude entry');

  expect(
    parseSpawnOverrides(claude, { model: 'claude-opus-4-5-20251101[1m]', effort: 'xhigh' }),
  ).toStrictEqual({
    ok: true,
    overrides: { model: 'claude-opus-4-5-20251101[1m]', effort: 'xhigh' },
  });
});

test.each([
  ['--dangerously-skip-permissions', "model must not start with '-' or hold control characters"],
  ['-m', "model must not start with '-' or hold control characters"],
  ['opus\nrm -rf', "model must not start with '-' or hold control characters"],
  ['opus\u001B[2J', "model must not start with '-' or hold control characters"],
  ['', 'model must be 1 to 200 characters'],
  ['m'.repeat(201), 'model must be 1 to 200 characters'],
])('it refuses the model %p as bad_args', (model, message) => {
  const [claude] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'claude',
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: 'claude',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: true,
              values: ['low', 'medium', 'high', 'xhigh', 'max'],
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(claude !== undefined, 'the agent list holds no claude entry');

  expect(parseSpawnOverrides(claude, { model })).toStrictEqual({
    ok: false,
    code: 'bad_args',
    message,
  });
});

test.each([
  [
    'ultra',
    {
      ok: false,
      code: 'unsupported_operation',
      message: "agent 'claude' takes effort low, medium, high, xhigh, max; got 'ultra'",
      problem: 'effort_unsupported',
    },
  ],
  [
    'minimal',
    {
      ok: false,
      code: 'unsupported_operation',
      message: "agent 'claude' takes effort low, medium, high, xhigh, max; got 'minimal'",
      problem: 'effort_unsupported',
    },
  ],
  [
    'HIGH',
    {
      ok: false,
      code: 'unsupported_operation',
      message: "agent 'claude' takes effort low, medium, high, xhigh, max; got 'HIGH'",
      problem: 'effort_unsupported',
    },
  ],
  [
    '--max',
    {
      ok: false,
      code: 'bad_args',
      message: "effort must not start with '-' or hold control characters",
    },
  ],
] as const)(
  'it refuses the effort %p outside the closed set the agent takes',
  (effort, refusal) => {
    const [claude] = buildAgentList(
      [
        buildMockAgentAdapter({
          id: 'claude',
          profile: {
            label: 'Claude',
            kind: 'claude',
            bin: 'claude',
            models: null,
            spawnOptions: {
              model: {
                supported: true,
                values: null,
                examples: [],
                default: null,
                backendEffect: 'applied',
                note: null,
              },
              effort: {
                supported: true,
                values: ['low', 'medium', 'high', 'xhigh', 'max'],
                examples: [],
                default: null,
                backendEffect: 'applied',
                note: null,
              },
            },
          },
        }),
      ],
      () => true,
      [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
    );

    invariant(claude !== undefined, 'the agent list holds no claude entry');

    expect(parseSpawnOverrides(claude, { effort })).toStrictEqual(refusal);
  },
);

test('it refuses an effort for an agent that takes none', () => {
  const [codex] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'codex',
        profile: {
          label: 'Codex',
          kind: 'codex',
          bin: 'codex',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(codex !== undefined, 'the agent list holds no codex entry');

  expect(parseSpawnOverrides(codex, { effort: 'high' })).toStrictEqual({
    ok: false,
    code: 'unsupported',
    message: "agent 'codex' takes no effort",
  });
});

test('it accepts any model for an agent whose model option has no closed set', () => {
  const [codex] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'codex',
        profile: {
          label: 'Codex',
          kind: 'codex',
          bin: 'codex',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(codex !== undefined, 'the agent list holds no codex entry');

  expect(parseSpawnOverrides(codex, { model: 'gpt-5.1-codex' })).toStrictEqual({
    ok: true,
    overrides: { model: 'gpt-5.1-codex' },
  });
});

test.each([
  ['an empty path', ''],
  ['a path with a newline', '/opt/plugins/band\n'],
  ['a path with an escape byte', '/opt/plugins/band\u001B[2J'],
  ['a path of 4097 characters', `/${'p'.repeat(4096)}`],
])('it refuses %s in pluginDirs as bad_args', (_label, directory) => {
  const [claude] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'claude',
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: 'claude',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: true,
              values: ['low', 'medium', 'high', 'xhigh', 'max'],
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            pluginDirs: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(claude !== undefined, 'the agent list holds no claude entry');

  expect(parseSpawnOverrides(claude, { pluginDirs: ['/opt/plugins/ok', directory] })).toStrictEqual(
    {
      ok: false,
      code: 'bad_args',
      message: 'each pluginDirs entry must be 1 to 4096 characters without control characters',
    },
  );
});

test('it accepts a 4096-character absolute path in pluginDirs', () => {
  const [claude] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'claude',
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: 'claude',
          models: null,
          spawnOptions: {
            model: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            effort: {
              supported: true,
              values: ['low', 'medium', 'high', 'xhigh', 'max'],
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
            pluginDirs: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(claude !== undefined, 'the agent list holds no claude entry');

  const directory = `/${'p'.repeat(4095)}`;

  expect(parseSpawnOverrides(claude, { pluginDirs: [directory] })).toStrictEqual({
    ok: true,
    overrides: { pluginDirs: [directory] },
  });
});

test('it passes the tools through for an agent with a tool inventory', () => {
  const [claude] = buildAgentList(
    [
      buildMockAgentAdapter({
        id: 'claude',
        profile: {
          label: 'Claude',
          kind: 'claude',
          bin: 'claude',
          models: null,
          spawnOptions: {
            model: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
            effort: {
              supported: false,
              values: null,
              examples: [],
              default: null,
              backendEffect: null,
              note: null,
            },
            tools: {
              supported: true,
              values: null,
              examples: [],
              default: null,
              backendEffect: 'applied',
              note: null,
            },
          },
        },
      }),
    ],
    () => true,
    [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
  );

  invariant(claude !== undefined, 'the agent list holds no claude entry');

  expect(parseSpawnOverrides(claude, { tools: ['Read', 'Grep'] })).toStrictEqual({
    ok: true,
    overrides: { tools: ['Read', 'Grep'] },
  });
});

test('it refuses tools for an agent with no tool inventory as an unsupported operation', () => {
  const [grok] = buildAgentList([buildMockAgentAdapter({ id: 'grok' })], () => true, [
    { id: 'local', remote: false, headless: true, credentials: { kind: 'none' } },
  ]);

  invariant(grok !== undefined, 'the agent list holds no grok entry');

  expect(parseSpawnOverrides(grok, { tools: ['Read'] })).toStrictEqual({
    ok: false,
    code: 'unsupported_operation',
    message: "agent 'grok' has no tool inventory, so it takes no tools",
    problem: 'no_tool_inventory',
  });
});

test.each(['', '-x', 'Read,Write', 'Read\u0007', 'r'.repeat(201)])(
  'it refuses the tool %p as bad args',
  (tool) => {
    const [claude] = buildAgentList(
      [
        buildMockAgentAdapter({
          id: 'claude',
          profile: {
            label: 'Claude',
            kind: 'claude',
            bin: 'claude',
            models: null,
            spawnOptions: {
              model: {
                supported: false,
                values: null,
                examples: [],
                default: null,
                backendEffect: null,
                note: null,
              },
              effort: {
                supported: false,
                values: null,
                examples: [],
                default: null,
                backendEffect: null,
                note: null,
              },
              tools: {
                supported: true,
                values: null,
                examples: [],
                default: null,
                backendEffect: 'applied',
                note: null,
              },
            },
          },
        }),
      ],
      () => true,
      [{ id: 'local', remote: false, headless: true, credentials: { kind: 'none' } }],
    );

    invariant(claude !== undefined, 'the agent list holds no claude entry');

    expect(parseSpawnOverrides(claude, { tools: ['Read', tool] })).toMatchObject({
      ok: false,
      code: 'bad_args',
    });
  },
);

test("it gives the session the spawn's model, effort and permission mode over the entry's, and the entry's skills then the spawn's", () => {
  expect(
    parseSpawnOverrides(
      buildMockAgentEntry(),
      {
        model: 'sonnet',
        effort: 'high',
        permissionMode: 'default',
        skills: ['/srv/skills/release-notes'],
      },
      {
        model: 'opus',
        effort: 'low',
        permissionMode: 'bypassPermissions',
        skills: ['/srv/skills/changelog'],
      },
    ),
  ).toStrictEqual({
    ok: true,
    overrides: {
      model: 'sonnet',
      effort: 'high',
      skills: ['/srv/skills/changelog', '/srv/skills/release-notes'],
      permissionMode: 'default',
    },
  });
});

test("it gives a session that sets none the entry's own model, effort, permission mode and skills", () => {
  expect(
    parseSpawnOverrides(
      buildMockAgentEntry(),
      {},
      {
        model: 'opus',
        effort: 'low',
        permissionMode: 'bypassPermissions',
        skills: ['/srv/skills/changelog'],
      },
    ),
  ).toStrictEqual({
    ok: true,
    overrides: {
      model: 'opus',
      effort: 'low',
      skills: ['/srv/skills/changelog'],
      permissionMode: 'bypassPermissions',
    },
  });
});

test('it refuses a permission mode the harness does not honour as an unsupported operation', () => {
  expect(
    parseSpawnOverrides(buildMockAgentEntry({ id: 'codex' }), { permissionMode: 'plan' }),
  ).toStrictEqual({
    ok: false,
    code: 'unsupported_operation',
    message:
      "agent 'codex' can't run under permission mode plan; it honours default, bypassPermissions",
    problem: 'permission_mode_unsupported',
  });
});

test('it refuses skills for an agent that reads none as an unsupported operation', () => {
  const entry = buildMockAgentEntry({ id: 'codex-app' });

  expect(
    parseSpawnOverrides(
      {
        ...entry,
        spawnOptions: {
          ...entry.spawnOptions,
          skills: { ...entry.spawnOptions.skills, supported: false, available: false },
        },
      },
      { skills: ['/srv/skills/release-notes'] },
    ),
  ).toStrictEqual({
    ok: false,
    code: 'unsupported_operation',
    message: "agent 'codex-app' reads no skills, so it takes no skills",
    problem: 'no_skills',
  });
});

test.each(['skills/release-notes', '/srv/../etc', '/srv/skills\u0007'])(
  'it refuses the skill folder %p as bad args',
  (skill) => {
    expect(parseSpawnOverrides(buildMockAgentEntry(), { skills: [skill] })).toMatchObject({
      ok: false,
      code: 'bad_args',
    });
  },
);
