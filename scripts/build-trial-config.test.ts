import { expect, test } from 'bun:test';
import { buildTrialConfig } from './build-trial-config';

test('it drops the remote daemons and keeps the rest of the config', () => {
  const trial = buildTrialConfig(
    JSON.stringify({ leader: 'ctrl+b', daemons: { far: { url: 'wss://far.example:7070' } } }),
  );

  expect(JSON.parse(trial)).toStrictEqual({ leader: 'ctrl+b' });
});

test('it keeps a config that names no remote daemon', () => {
  const trial = buildTrialConfig(JSON.stringify({ sources: { dirs: { roots: ['~/code'] } } }));

  expect(JSON.parse(trial)).toStrictEqual({ sources: { dirs: { roots: ['~/code'] } } });
});

test('it refuses a config file that holds no JSON object', () => {
  expect(() => buildTrialConfig('[]')).toThrowWithMessage(Error, /no JSON object/u);
});
