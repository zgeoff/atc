import { expect, test } from 'bun:test';
import { buildTrialConfig } from './build-trial-config';

test('it drops the remote daemons and keeps the rest of the config', () => {
  const trial = buildTrialConfig(
    JSON.stringify({ leader: 'ctrl-g', daemons: { far: { url: 'wss://far.example:7070' } } }),
    '/home/ada',
  );

  expect(JSON.parse(trial)).toStrictEqual({ leader: 'ctrl-g' });
});

test('it drops the workspace roots and keeps the other workspace settings', () => {
  const trial = buildTrialConfig(
    JSON.stringify({
      workspaces: {
        root: '/srv/checkouts',
        targets: { local: '/home/ada/checkouts' },
        gitTransports: ['ssh'],
      },
    }),
    '/home/ada',
  );

  expect(JSON.parse(trial)).toStrictEqual({ workspaces: { gitTransports: ['ssh'] } });
});

test.each([
  ['~/code', '/home/ada/code'],
  ['~', '/home/ada'],
  ['~/code/*/.worktrees/*', '/home/ada/code/*/.worktrees/*'],
  ['/srv/repos', '/srv/repos'],
])('it reads the directory root %s from the real home as %s', (root, expected) => {
  const trial = buildTrialConfig(
    JSON.stringify({ sources: { dirs: { roots: [root] } } }),
    '/home/ada',
  );

  expect(JSON.parse(trial)).toStrictEqual({ sources: { dirs: { roots: [expected] } } });
});

test('it reads a `~` root of a named directory source from the real home', () => {
  const trial = buildTrialConfig(
    JSON.stringify({ sources: { work: { kind: 'dirs', roots: ['~/work'] } } }),
    '/home/ada',
  );

  expect(JSON.parse(trial)).toStrictEqual({
    sources: { work: { kind: 'dirs', roots: ['/home/ada/work'] } },
  });
});

test('it reads a `~` root of the top-level dirs entry from the real home', () => {
  const trial = buildTrialConfig(JSON.stringify({ dirs: { roots: ['~/work'] } }), '/home/ada');

  expect(JSON.parse(trial)).toStrictEqual({ dirs: { roots: ['/home/ada/work'] } });
});

test('it starts from an empty config when there is no config file', () => {
  expect(JSON.parse(buildTrialConfig(undefined, '/home/ada'))).toStrictEqual({});
});

test('it refuses a config file that holds no JSON object', () => {
  expect(() => buildTrialConfig('[]', '/home/ada')).toThrowWithMessage(Error, /no JSON object/u);
});
