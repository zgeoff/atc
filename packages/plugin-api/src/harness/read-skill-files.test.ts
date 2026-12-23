import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { readSkillFiles, readSkillFolderProblem } from './read-skill-files';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-read-skill-files-');
  const warnings: string[] = [];

  return {
    directory: temporaryDirectory.path,
    warnings,
    warn: (line: string) => {
      warnings.push(line);
    },
  };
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

test('it reads a path named twice once, in its last place', () => {
  const ctx = setupTest();
  const team = join(ctx.directory, 'team');
  const mine = join(ctx.directory, 'mine', 'lint-fix');

  mkdirSync(join(team, 'lint-fix'), { recursive: true });
  mkdirSync(join(team, 'no-skill'));
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(team, 'lint-fix', 'SKILL.md'), 'Fix the team lint.\n');
  writeFileSync(join(mine, 'SKILL.md'), 'Fix my lint.\n');

  expect(readSkillFiles([join(team, '*'), mine, join(team, '*')], ctx.warn)).toStrictEqual({
    'atc-skills/skills/lint-fix/SKILL.md': Buffer.from('Fix the team lint.\n'),
  });

  expect(ctx.warnings).toHaveLength(1);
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

test('it copies every skill of a folder whose path ends in /*, and warns once of what it cannot copy', () => {
  const ctx = setupTest();
  const shared = join(ctx.directory, 'shared');

  for (const name of ['.draft', 'changelog', 'leaky', 'long', 'release-notes']) {
    mkdirSync(join(shared, name), { recursive: true });
    writeFileSync(join(shared, name, 'SKILL.md'), `Write the ${name}.\n`);
  }

  writeFileSync(join(ctx.directory, 'outside.md'), 'A private note.\n');
  symlinkSync(join(ctx.directory, 'outside.md'), join(shared, 'leaky', 'notes.md'));
  writeFileSync(join(shared, 'long', 'n'.repeat(101)), 'A name no archive takes.\n');
  mkdirSync(join(shared, 'no-skill'));
  writeFileSync(join(shared, 'README.md'), 'The shared skills.\n');
  symlinkSync(shared, join(ctx.directory, 'current'));

  expect(readSkillFiles([join(ctx.directory, 'current', '*')], ctx.warn)).toStrictEqual({
    'atc-skills/skills/changelog/SKILL.md': Buffer.from('Write the changelog.\n'),
    'atc-skills/skills/release-notes/SKILL.md': Buffer.from('Write the release-notes.\n'),
  });

  expect(ctx.warnings).toStrictEqual([
    [
      `atc skills '${join(ctx.directory, 'current', '*')}' left out: '${join(shared, 'leaky')}' (skill folder '${join(shared, 'leaky')}' links notes.md to a path outside the skill folder)`,
      `'${join(shared, 'long')}' (archive path does not fit a ustar header: atc-skills/skills/long/${'n'.repeat(101)})`,
      `'${join(shared, 'no-skill')}' (skill folder '${join(shared, 'no-skill')}' holds no SKILL.md)`,
    ].join('; '),
  ]);
});

test('it copies the skills of the folder that a link before /* now points at', () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.directory, 'old', 'changelog'), { recursive: true });
  mkdirSync(join(ctx.directory, 'new', 'release-notes'), { recursive: true });
  writeFileSync(join(ctx.directory, 'old', 'changelog', 'SKILL.md'), 'Write the changelog.\n');
  writeFileSync(join(ctx.directory, 'new', 'release-notes', 'SKILL.md'), 'Write the notes.\n');
  symlinkSync('old', join(ctx.directory, 'current'));
  readSkillFiles([join(ctx.directory, 'current', '*')]);
  unlinkSync(join(ctx.directory, 'current'));
  symlinkSync('new', join(ctx.directory, 'current'));

  expect(readSkillFiles([join(ctx.directory, 'current', '*')])).toStrictEqual({
    'atc-skills/skills/release-notes/SKILL.md': Buffer.from('Write the notes.\n'),
  });
});

test('it copies nothing for a path that ends in /* whose folder is missing, and warns with the path', () => {
  const ctx = setupTest();

  expect(readSkillFiles([join(ctx.directory, 'absent', '*')], ctx.warn)).toStrictEqual({});

  expect(ctx.warnings).toStrictEqual([
    expect.stringMatching(/^atc skills '.*\/absent\/\*' left out: .*ENOENT/u),
  ]);
});

test('it warns of a folder before /* that holds no skill folder', () => {
  const ctx = setupTest();

  expect(readSkillFiles([join(ctx.directory, '*')], ctx.warn)).toStrictEqual({});

  expect(ctx.warnings).toStrictEqual([
    `atc skills '${join(ctx.directory, '*')}' left out: '${ctx.directory}' holds no skill folder`,
  ]);
});

test('#readSkillFolderProblem finds none in a path that ends in /*, even when its folder is missing', () => {
  const ctx = setupTest();

  expect(readSkillFolderProblem(join(ctx.directory, 'absent', '*'))).toBeNull();
});
