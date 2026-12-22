import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { buildClaudeArgs } from './build-claude-args';

function setupTest() {
  return {
    paths: {
      leadArgs: [],
      scratch: null,
      settings: '/tmp/settings.json',
      pluginDir: '/tmp/bridge',
      pluginDirs: [],
    },
  };
}

test('it starts a fresh launch under the session id atc picked', () => {
  const ctx = setupTest();

  const args = buildClaudeArgs(
    [],
    { prompt: '', resume: false, launchSessionID: toAgentSessionID('a-picked') },
    ctx.paths,
  );

  expect(args).toStrictEqual([
    '--session-id',
    'a-picked',
    '--settings',
    '/tmp/settings.json',
    '--plugin-dir',
    '/tmp/bridge',
  ]);
});

test('it passes no session id to a launch that resumes one', () => {
  const ctx = setupTest();
  const args = buildClaudeArgs([], { prompt: '', resume: toAgentSessionID('a-old') }, ctx.paths);

  expect(args).not.toContain('--session-id');
  expect(args.slice(-2)).toStrictEqual(['--resume', 'a-old']);
});

test('it passes only the resume to a launch that resumes the session id atc picked', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-picked');
  const args = buildClaudeArgs([], { prompt: '', resume: id, launchSessionID: id }, ctx.paths);

  expect(args).not.toContain('--session-id');
  expect(args.slice(-2)).toStrictEqual(['--resume', 'a-picked']);
});

test('it forks a picker launch into the session id atc picked', () => {
  const ctx = setupTest();

  const args = buildClaudeArgs(
    [],
    { prompt: '', resume: true, launchSessionID: toAgentSessionID('a-picked') },
    ctx.paths,
  );

  expect(args).toStrictEqual([
    '--session-id',
    'a-picked',
    '--settings',
    '/tmp/settings.json',
    '--plugin-dir',
    '/tmp/bridge',
    '--resume',
    '--fork-session',
  ]);
});

test('it drops the configured flags that would pick another conversation from a launch under an id atc picked', () => {
  const ctx = setupTest();

  const args = buildClaudeArgs(
    ['--verbose', '--continue', '--session-id', 'a-configured', '-r', 'a-other', '--fork-session'],
    { prompt: '', resume: false, launchSessionID: toAgentSessionID('a-picked') },
    ctx.paths,
  );

  expect(args).toStrictEqual([
    '--verbose',
    '--session-id',
    'a-picked',
    '--settings',
    '/tmp/settings.json',
    '--plugin-dir',
    '/tmp/bridge',
  ]);
});

test('it drops the configured flags that would fork or pick another conversation from a launch that resumes one', () => {
  const ctx = setupTest();

  const args = buildClaudeArgs(
    ['--verbose', '--fork-session', '--continue', '--session-id', 'a-configured'],
    { prompt: '', resume: toAgentSessionID('a-old') },
    ctx.paths,
  );

  expect(args).toStrictEqual([
    '--verbose',
    '--settings',
    '/tmp/settings.json',
    '--plugin-dir',
    '/tmp/bridge',
    '--resume',
    'a-old',
  ]);
});
