import { expect, test } from 'bun:test';
import { buildAgentEntrySchema } from './build-agent-entry-schema';

test('it reports one issue per problem, in the order the entry holds its fields', () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'grok',
      fields: [],
      defaultLabel: 'Grok',
      optionValues: { permissionModes: [], effortLevels: null },
    },
    { authProfiles: new Map(), entryID: 'grok', foreignFields: new Set(['settings']) },
  );

  const result = schema.safeParse({ colour: 'red', bin: '', settings: {} });

  expect(result.error?.issues.map((issue) => issue.message)).toStrictEqual([
    'unknown field colour',
    'bin must be a non-empty string',
    'settings is not valid for kind grok',
  ]);
});

test.each(['claude', 'codex', 'grok'] as const)(
  'it refuses a %s entry whose env sets a variable in the names atc keeps',
  (kind) => {
    const schema = buildAgentEntrySchema(
      {
        kind,
        fields: [],
        defaultLabel: 'Agent',
        optionValues: { permissionModes: [], effortLevels: null },
      },
      { authProfiles: new Map(), entryID: kind, foreignFields: new Set() },
    );

    const result = schema.safeParse({ env: { ATC_NOTES_DIR: '/srv/notes', NOTES_REGION: 'eu' } });

    expect(result.error?.issues.map((issue) => issue.message)).toStrictEqual([
      'env must not set ATC_NOTES_DIR, which atc keeps for the variables it sets itself',
    ]);
  },
);

test.each(['notes vault', '1NOTES', 'NOTES=VAULT', ''])(
  'it refuses an entry whose env key %p is not a variable name',
  (key) => {
    const schema = buildAgentEntrySchema(
      {
        kind: 'codex',
        fields: [],
        defaultLabel: 'Codex',
        optionValues: { permissionModes: [], effortLevels: null },
      },
      { authProfiles: new Map(), entryID: 'codex', foreignFields: new Set() },
    );

    const result = schema.safeParse({ env: { [key]: 'desk/notes-key' } });

    expect(result.error?.issues.map((issue) => issue.message)).toStrictEqual([
      `env key ${JSON.stringify(key)} is not a variable name: use letters, digits and underscores, and start with a letter or underscore`,
    ]);
  },
);

test("it runs the kind's own read once every field has the right type", () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'codex',
      fields: ['auth'],
      defaultLabel: 'Codex',
      optionValues: { permissionModes: [], effortLevels: null },
      read: (args) => ({ entry: { ...args.entry, label: 'read' }, warnings: ['kept'] }),
    },
    { authProfiles: new Map(), entryID: 'codex-b', foreignFields: new Set() },
  );

  expect(schema.safeParse({ kind: 'codex', auth: {} }).data).toStrictEqual({
    entry: {
      id: 'codex-b',
      kind: 'codex',
      label: 'read',
      mark: 'c',
      bin: 'codex',
      args: [],
      env: {},
    },
    warnings: ['kept'],
  });
});

test("it refuses an entry with every problem the kind's own read returns", () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'codex',
      fields: ['auth'],
      defaultLabel: 'Codex',
      optionValues: { permissionModes: [], effortLevels: null },
      read: () => ({ problems: ['auth is wrong', 'auth is still wrong'] }),
    },
    { authProfiles: new Map(), entryID: 'codex', foreignFields: new Set() },
  );

  const result = schema.safeParse({ auth: {} });

  expect(result.error?.issues.map((issue) => issue.message)).toStrictEqual([
    'auth is wrong',
    'auth is still wrong',
  ]);
});

test('it shows the label of its kind for the id that is the kind, and the id for any other', () => {
  const context = { authProfiles: new Map(), foreignFields: new Set<string>() };

  const spec = {
    kind: 'grok',
    fields: [],
    defaultLabel: 'Grok',
    optionValues: { permissionModes: [], effortLevels: null },
  } as const;

  const own = buildAgentEntrySchema(spec, { ...context, entryID: 'grok' }).safeParse({});
  const other = buildAgentEntrySchema(spec, { ...context, entryID: 'fast' }).safeParse({});

  expect(own.data?.entry.label).toBe('Grok');
  expect(other.data?.entry.label).toBe('fast');
});

test('it carries appServer onto the entry', () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'codex',
      fields: ['appServer'],
      defaultLabel: 'Codex',
      optionValues: { permissionModes: [], effortLevels: null },
    },
    { authProfiles: new Map(), entryID: 'codex', foreignFields: new Set() },
  );

  expect(schema.safeParse({ appServer: true }).data?.entry.appServer).toBe(true);
});

test('it refuses an appServer that is not true or false', () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'codex',
      fields: ['appServer'],
      defaultLabel: 'Codex',
      optionValues: { permissionModes: [], effortLevels: null },
    },
    { authProfiles: new Map(), entryID: 'codex', foreignFields: new Set() },
  );

  const result = schema.safeParse({ appServer: 'yes' });

  expect(result.error?.issues.map((issue) => issue.message)).toStrictEqual([
    'appServer must be true or false',
  ]);
});

test('it carries absolute and ~/ plugin folders onto the entry as written', () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'claude',
      fields: ['pluginDirs'],
      defaultLabel: 'Claude',
      optionValues: { permissionModes: [], effortLevels: null },
    },
    { authProfiles: new Map(), entryID: 'claude', foreignFields: new Set() },
  );

  expect(
    schema.safeParse({ pluginDirs: ['~/plugins/band', '/opt/plugins/shared'] }).data?.entry
      .pluginDirs,
  ).toStrictEqual(['~/plugins/band', '/opt/plugins/shared']);
});

test('it leaves an empty plugin folder list off the entry', () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'claude',
      fields: ['pluginDirs'],
      defaultLabel: 'Claude',
      optionValues: { permissionModes: [], effortLevels: null },
    },
    { authProfiles: new Map(), entryID: 'claude', foreignFields: new Set() },
  );

  expect(schema.safeParse({ pluginDirs: [] }).data?.entry).toStrictEqual({
    id: 'claude',
    kind: 'claude',
    label: 'Claude',
    mark: 'c',
    bin: 'claude',
    args: [],
    env: {},
  });
});

test.each([
  ['a relative path', ['plugins/band']],
  ['a path under another user home', ['~sam/plugins']],
  ['a bare ~', ['~']],
  ['a path with a .. segment', ['/opt/plugins/link/../band']],
  ['a path with a newline', ['/opt/plugins/band\n']],
  ['an empty path', ['']],
  ['a string in place of a list', '/opt/plugins/shared'],
])('it refuses pluginDirs that hold %s', (_label, pluginDirs) => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'claude',
      fields: ['pluginDirs'],
      defaultLabel: 'Claude',
      optionValues: { permissionModes: [], effortLevels: null },
    },
    { authProfiles: new Map(), entryID: 'claude', foreignFields: new Set() },
  );

  const result = schema.safeParse({ pluginDirs });

  expect(result.error?.issues.map((issue) => issue.message)).toStrictEqual([
    'pluginDirs must be an array of absolute paths or paths that start with ~/, each without a .. segment or control characters',
  ]);
});

test("it carries the entry's skills, permission mode, model and effort onto the entry", () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'grok',
      fields: [],
      defaultLabel: 'Grok',
      optionValues: { permissionModes: ['default', 'plan'], effortLevels: ['low', 'high'] },
    },
    { authProfiles: new Map(), entryID: 'grok', foreignFields: new Set() },
  );

  expect(
    schema.safeParse({
      skills: ['~/skills/release-notes'],
      permissionMode: 'plan',
      model: 'grok-code-fast',
      effort: 'high',
    }).data?.entry,
  ).toStrictEqual({
    id: 'grok',
    kind: 'grok',
    label: 'Grok',
    mark: 'g',
    bin: 'grok',
    args: [],
    env: {},
    skills: ['~/skills/release-notes'],
    permissionMode: 'plan',
    model: 'grok-code-fast',
    effort: 'high',
  });
});

test("it refuses a permission mode and an effort the kind's harness does not honour", () => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'codex',
      fields: [],
      defaultLabel: 'Codex',
      optionValues: { permissionModes: ['default', 'bypassPermissions'], effortLevels: ['low'] },
    },
    { authProfiles: new Map(), entryID: 'codex', foreignFields: new Set() },
  );

  const result = schema.safeParse({ permissionMode: 'plan', effort: 'max' });

  expect(result.error?.issues.map((issue) => issue.message)).toStrictEqual([
    'permissionMode plan is not one that kind codex honours: use default, bypassPermissions',
    'effort max is not one that kind codex honours: use low',
  ]);
});

test.each([
  ['permissionMode', 'yolo'],
  ['model', '--dangerously-skip'],
  ['effort', ''],
  ['skills', ['skills/release-notes']],
])('it refuses an entry whose %s is %p', (field, value) => {
  const schema = buildAgentEntrySchema(
    {
      kind: 'claude',
      fields: [],
      defaultLabel: 'Claude',
      optionValues: { permissionModes: ['default'], effortLevels: null },
    },
    { authProfiles: new Map(), entryID: 'claude', foreignFields: new Set() },
  );

  expect(schema.safeParse({ [field]: value }).success).toBeFalse();
});
