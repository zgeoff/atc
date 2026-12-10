import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { writeLocalSkillFiles } from './write-local-skill-files';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-write-local-skill-files-');

  return { directory: temporaryDirectory.path };
}

test("it writes a private copy of each skill into the session's folder and returns the folder that holds them", () => {
  const ctx = setupTest();
  const skill = join(ctx.directory, 'release-notes');
  const session = join(ctx.directory, 'sessions', 's1');

  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), 'Write the notes.\n');

  const root = writeLocalSkillFiles(session, [skill]);

  expect({
    root,
    copy: readFileSync(join(root, 'skills', 'release-notes', 'SKILL.md'), 'utf8'),
    mode: statSync(join(root, 'skills', 'release-notes', 'SKILL.md')).mode & 0o777,
  }).toStrictEqual({
    root: join(session, 'atc-skills'),
    copy: 'Write the notes.\n',
    mode: 0o600,
  });
});

test('it drops a skill the session no longer has from an earlier launch', () => {
  const ctx = setupTest();
  const session = join(ctx.directory, 'sessions', 's1');
  const old = join(ctx.directory, 'changelog');
  const current = join(ctx.directory, 'release-notes');

  for (const skill of [old, current]) {
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), 'A skill.\n');
  }

  writeLocalSkillFiles(session, [old]);

  const root = writeLocalSkillFiles(session, [current]);

  expect(readdirSync(join(root, 'skills'))).toStrictEqual(['release-notes']);
});
