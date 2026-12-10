import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readSkillFiles } from './read-skill-files';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-read-skill-files-');

  return { directory: temporaryDirectory.path };
}

test("it copies each skill folder's files under atc-skills/skills, keeping a script executable", () => {
  const ctx = setupTest();
  const skill = join(ctx.directory, 'release-notes');

  mkdirSync(join(skill, 'scripts'), { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');
  writeFileSync(join(skill, 'scripts', 'collect.sh'), 'echo notes\n');
  chmodSync(join(skill, 'scripts', 'collect.sh'), 0o755);

  expect(readSkillFiles([skill])).toStrictEqual({
    'atc-skills/skills/release-notes/SKILL.md': Buffer.from('Write the notes.\n'),
    'atc-skills/skills/release-notes/scripts/collect.sh': {
      content: Buffer.from('echo notes\n'),
      mode: 0o755,
    },
  });
});

test('it keeps only the later skill of two with the same folder name', () => {
  const ctx = setupTest();
  const first = join(ctx.directory, 'team', 'lint-fix');
  const second = join(ctx.directory, 'mine', 'lint-fix');

  mkdirSync(first, { recursive: true });
  mkdirSync(second, { recursive: true });
  writeFileSync(join(first, 'SKILL.md'), 'Fix the team lint.\n');
  writeFileSync(join(first, 'notes.md'), 'Team notes.\n');
  writeFileSync(join(second, 'SKILL.md'), 'Fix my lint.\n');

  expect(readSkillFiles([first, second])).toStrictEqual({
    'atc-skills/skills/lint-fix/SKILL.md': Buffer.from('Fix my lint.\n'),
  });
});

test('it copies a folder that links back to one above it only once', () => {
  const ctx = setupTest();
  const skill = join(ctx.directory, 'release-notes');

  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');
  symlinkSync(skill, join(skill, 'loop'));

  expect(Object.keys(readSkillFiles([skill]))).toStrictEqual([
    'atc-skills/skills/release-notes/SKILL.md',
  ]);
});

test('it refuses a folder with no SKILL.md as bad args', () => {
  const ctx = setupTest();

  expect(() => readSkillFiles([ctx.directory])).toThrow(
    expect.objectContaining({ code: 'bad_args' }),
  );
});

test.each([
  ['a file', 'notes.md', 'outside.md'],
  ['a folder', 'references', 'outside-folder'],
])('it refuses a skill that links %s outside its folder as bad args', (_kind, name, target) => {
  const ctx = setupTest();
  const skill = join(ctx.directory, 'release-notes');

  mkdirSync(skill);
  mkdirSync(join(ctx.directory, 'outside-folder'));
  writeFileSync(join(ctx.directory, 'outside.md'), 'A private note.\n');
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');
  symlinkSync(join(ctx.directory, target), join(skill, name));

  expect(() => readSkillFiles([skill])).toThrow(expect.objectContaining({ code: 'bad_args' }));
});

test('it copies a skill whose own folder is a link to it', () => {
  const ctx = setupTest();
  const skill = join(ctx.directory, 'shared', 'release-notes');

  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');
  symlinkSync(skill, join(ctx.directory, 'release-notes'));

  expect(readSkillFiles([join(ctx.directory, 'release-notes')])).toStrictEqual({
    'atc-skills/skills/release-notes/SKILL.md': Buffer.from('Write the notes.\n'),
  });
});
