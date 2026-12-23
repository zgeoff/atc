import { expect, test } from 'bun:test';
import invariant from 'tiny-invariant';
import { migrateSourceKeys } from './migrate-source-keys';

test('it moves the roots and the owner into sources and drops the sections they leave empty', () => {
  expect(
    migrateSourceKeys({
      leader: 'ctrl-a',
      dirs: { roots: ['~/code'] },
      workspaces: { githubOwner: 'acme-tools', sources: null },
    }),
  ).toStrictEqual({
    kind: 'migrated',
    config: {
      leader: 'ctrl-a',
      sources: { dirs: { roots: ['~/code'] }, github: { owner: 'acme-tools' }, git: {} },
    },
    renames: [
      { from: 'dirs', to: 'sources.dirs' },
      { from: 'workspaces.githubOwner', to: 'sources.github.owner' },
      { from: 'workspaces.sources', to: 'sources' },
    ],
    leftOut: [],
  });
});

test('it puts sources in the place of the first old name and keeps the rest of workspaces', () => {
  const result = migrateSourceKeys({
    workspaces: { root: '~/ws', sources: ['git'] },
    leader: 'ctrl-a',
    dirs: {},
  });

  invariant(result.kind === 'migrated', 'expected the file to migrate');

  expect(Object.entries(result.config)).toStrictEqual([
    ['sources', { git: {} }],
    ['workspaces', { root: '~/ws' }],
    ['leader', 'ctrl-a'],
  ]);
});

test('it lists the sources in the order the old list gave them, each once', () => {
  const result = migrateSourceKeys({ workspaces: { sources: ['git', 'dirs', 'git'] } });

  invariant(result.kind === 'migrated', 'expected the file to migrate');

  expect(JSON.stringify(result.config)).toBe('{"sources":{"git":{},"dirs":{}}}');
});

test.each([['dirs'], [['dirs', 7]], [['dirs', '']]])(
  'it offers all three sources for the unusable source list %j and says so',
  (sources) => {
    expect(migrateSourceKeys({ workspaces: { sources } })).toMatchObject({
      config: { sources: { dirs: {}, github: {}, git: {} } },
      leftOut: ['workspaces.sources is left out: it is not an array of source ids'],
    });
  },
);

test.each<[Record<string, unknown>, Record<string, unknown>, string]>([
  [
    { dirs: { roots: ['/srv/work', 7, ''] } },
    { dirs: { roots: ['/srv/work'] }, github: {}, git: {} },
    'each value in dirs.roots that is not a non-empty string is left out',
  ],
  [
    { dirs: { roots: ['/srv/work'], depth: 2 } },
    { dirs: { roots: ['/srv/work'] }, github: {}, git: {} },
    'dirs.depth is left out: sources.dirs holds only roots',
  ],
  [
    { dirs: { roots: '/srv/work' } },
    { dirs: {}, github: {}, git: {} },
    'dirs.roots is left out: it is not an array of strings',
  ],
  [
    { workspaces: { githubOwner: 'acme/tools' } },
    { dirs: {}, github: {}, git: {} },
    'workspaces.githubOwner is left out: it is not a GitHub account or organization',
  ],
  [
    { workspaces: { sources: ['forge', 'git'] } },
    { git: {} },
    "'forge' in workspaces.sources is left out: atc offers no such source",
  ],
  [
    { workspaces: { sources: ['git'] }, dirs: { roots: ['/srv/work'] } },
    { git: {} },
    'dirs.roots is left out: workspaces.sources does not list dirs',
  ],
  [
    { workspaces: { sources: ['git'], githubOwner: 'acme-tools' } },
    { git: {} },
    'workspaces.githubOwner is left out: workspaces.sources does not list github',
  ],
])('it migrates %j and says what it leaves out', (config, sources, line) => {
  expect(migrateSourceKeys(config)).toMatchObject({ config: { sources }, leftOut: [line] });
});

test.each([
  [{ sources: {}, dirs: { roots: ['~/code'] } }, 'dirs'],
  [
    { sources: { github: {} }, workspaces: { githubOwner: 'south-labs' } },
    'workspaces.githubOwner',
  ],
  [{ sources: {}, workspaces: { sources: null } }, 'workspaces.sources'],
])('it refuses %j and names the old key to delete', (config, key) => {
  expect(migrateSourceKeys(config)).toStrictEqual({
    kind: 'conflict',
    detail: `config.json sets sources and also ${key}, an old name for settings that sources now holds; copy any value you still need into sources, then delete ${key}`,
  });
});

test.each([
  [{}],
  [{ workspaces: { root: '~/ws' } }],
  [{ sources: { dirs: { roots: ['~/code'] } }, workspaces: {} }],
])('it leaves %j unchanged', (config) => {
  expect(migrateSourceKeys(config)).toStrictEqual({
    kind: 'migrated',
    config,
    renames: [],
    leftOut: [],
  });
});
