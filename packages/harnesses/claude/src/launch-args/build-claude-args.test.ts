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
