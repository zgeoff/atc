import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toAgentSessionID } from '@atcx/contract';
import { updateEnv } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { resolveReviveOptions } from './resolve-revive-options';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-revive-options-');

  updateEnv('CLAUDE_CONFIG_DIR', undefined);

  return {
    directory: temporaryDirectory.path,
    writeTranscript: (home: string, id: string) => {
      const project = join(home, 'projects', '-srv-orchard');

      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, `${id}.jsonl`), '{}\n');
    },
  };
}

test('it starts a revived session under its id again when the session has no transcript', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-quiet');

  ctx.writeTranscript(join(ctx.directory, '.claude'), 'a-other');

  const options = resolveReviveOptions(
    { prompt: '', resume: id, launchSessionID: id, model: 'haiku' },
    null,
    ctx.directory,
  );

  expect(options).toStrictEqual({
    prompt: '',
    resume: false,
    launchSessionID: id,
    model: 'haiku',
  });
});

test('it starts a revived session under its id again when Claude has no projects folder', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-quiet');

  const options = resolveReviveOptions(
    { prompt: '', resume: id, launchSessionID: id },
    null,
    ctx.directory,
  );

  expect(options.resume).toBeFalse();
});

test('it resumes a revived session whose transcript exists', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-talked');

  ctx.writeTranscript(join(ctx.directory, '.claude'), id);

  const options = resolveReviveOptions(
    { prompt: '', resume: id, launchSessionID: id },
    null,
    ctx.directory,
  );

  expect(options.resume).toBe(id);
});

test('it resumes a revived session whose transcript is in the config folder its launch sets', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-talked');
  const configured = join(ctx.directory, 'orchard-config');

  ctx.writeTranscript(configured, id);

  const options = resolveReviveOptions(
    { prompt: '', resume: id, launchSessionID: id },
    configured,
    ctx.directory,
  );

  expect(options.resume).toBe(id);
});

test('it resumes an id that came with no launch id, transcript or not', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-asked');
  const options = resolveReviveOptions({ prompt: '', resume: id }, null, ctx.directory);

  expect(options).toStrictEqual({ prompt: '', resume: id });
});

test('it resumes a revived session when its launch sets a relative config folder', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-unsure');

  const options = resolveReviveOptions(
    { prompt: '', resume: id, launchSessionID: id },
    'orchard-config',
    ctx.directory,
  );

  expect(options.resume).toBe(id);
});

test('it resumes a revived session when the projects folder cannot be read', () => {
  const ctx = setupTest();
  const id = toAgentSessionID('a-unsure');

  mkdirSync(join(ctx.directory, '.claude'));
  writeFileSync(join(ctx.directory, '.claude', 'projects'), 'not a folder');

  const options = resolveReviveOptions(
    { prompt: '', resume: id, launchSessionID: id },
    null,
    ctx.directory,
  );

  expect(options.resume).toBe(id);
});
