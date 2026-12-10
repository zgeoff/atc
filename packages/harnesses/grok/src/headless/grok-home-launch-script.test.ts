import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { GROK_HOME_LAUNCH_SCRIPT } from './grok-home-launch-script';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-grok-home-launch-');

  return {
    directory: temporaryDirectory.path,
    runLaunch: async (home: string, owner: string, argv: readonly string[]) => {
      const skills = join(temporaryDirectory.path, 'atc-skills', 'skills');

      const child = Bun.spawn(
        ['sh', '-c', GROK_HOME_LAUNCH_SCRIPT, 'sh', home, owner, skills, ...argv],
        { stdout: 'pipe', stderr: 'pipe' },
      );

      return {
        exitCode: await child.exited,
        stdout: await new Response(child.stdout).text(),
      };
    },
  };
}

test("it makes the session's home, private, and runs the command with its args", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'session folder', 'grok-home');

  const run = await ctx.runLaunch(home, join(ctx.directory, 'owner'), ['echo', 'one turn']);

  expect(run).toStrictEqual({ exitCode: 0, stdout: 'one turn\n' });
  expect(statSync(home).mode & 0o777).toBe(0o700);
});

test("it links the owner's auth.json and config.toml into the session's home, again on a later turn", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'grok-home');
  const owner = join(ctx.directory, 'owner home');

  await ctx.runLaunch(home, owner, ['true']);
  await ctx.runLaunch(home, owner, ['true']);

  expect([
    readlinkSync(join(home, 'auth.json')),
    readlinkSync(join(home, 'config.toml')),
  ]).toStrictEqual([join(owner, 'auth.json'), join(owner, 'config.toml')]);
});

test("it links the owner's session store into the session's home, again on a later turn", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'grok-home');
  const owner = join(ctx.directory, 'owner home');

  mkdirSync(join(owner, 'sessions'), { recursive: true });

  await ctx.runLaunch(home, owner, ['true']);
  await ctx.runLaunch(home, owner, ['true']);

  expect(readlinkSync(join(home, 'sessions'))).toBe(join(owner, 'sessions'));
});

test("it makes the owner's session store when it has none, and links it, so a turn in a fresh profile saves where a terminal finds it", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'grok-home');
  const owner = join(ctx.directory, 'owner home');

  await ctx.runLaunch(home, owner, ['true']);

  expect([
    statSync(join(owner, 'sessions')).isDirectory(),
    readlinkSync(join(home, 'sessions')),
  ]).toStrictEqual([true, join(owner, 'sessions')]);
});

test("it links the session's skills and the owner's into a skills folder of the session's own, the session's skill winning a shared name", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'grok-home');
  const owner = join(ctx.directory, 'owner home');
  const skills = join(ctx.directory, 'atc-skills', 'skills');

  for (const skill of [
    join(skills, 'release-notes'),
    join(skills, 'lint-fix'),
    join(owner, 'skills', 'lint-fix'),
    join(owner, 'skills', 'changelog'),
  ]) {
    mkdirSync(skill, { recursive: true });
  }

  await ctx.runLaunch(home, owner, ['true']);

  expect({
    links: ['release-notes', 'lint-fix', 'changelog'].map((name) =>
      readlinkSync(join(home, 'skills', name)),
    ),
    owner: readdirSync(join(owner, 'skills')).toSorted(),
  }).toStrictEqual({
    links: [
      join(skills, 'release-notes'),
      join(skills, 'lint-fix'),
      join(owner, 'skills', 'changelog'),
    ],
    owner: ['changelog', 'lint-fix'],
  });
});
