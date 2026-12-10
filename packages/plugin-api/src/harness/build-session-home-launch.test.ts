import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildSessionHomeLaunch } from './build-session-home-launch';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-session-home-launch-');

  return {
    directory: temporaryDirectory.path,
    runLaunch: async (
      sessionHome: Parameters<typeof buildSessionHomeLaunch>[0],
      argv: readonly string[],
      env: Readonly<Record<string, string>>,
    ) => {
      const launch = buildSessionHomeLaunch(sessionHome, argv);

      const child = Bun.spawn([launch.bin, ...launch.args], {
        env: { PATH: process.env['PATH'] ?? '', ...env },
        stdout: 'pipe',
        stderr: 'pipe',
      });

      return {
        exitCode: await child.exited,
        stdout: await new Response(child.stdout).text(),
      };
    },
  };
}

test("it runs the command with the variable naming the session's home", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'sessions', 's1', 'agent-home');

  const run = await ctx.runLaunch(
    {
      variable: 'AGENT_HOME',
      defaultFolder: '.agent',
      home,
      owner: join(ctx.directory, 'owner'),
      skills: join(ctx.directory, 'sessions', 's1', 'atc-skills', 'skills'),
    },
    ['sh', '-c', 'printf %s "$AGENT_HOME"'],
    {},
  );

  expect(run).toStrictEqual({ exitCode: 0, stdout: home });
});

test("it links each entry of the owner's home the variable names but skills, and leaves the owner's skills untouched", async () => {
  const ctx = setupTest();
  const owner = join(ctx.directory, 'owner');
  const home = join(ctx.directory, 'agent-home');
  const skills = join(ctx.directory, 'atc-skills', 'skills');

  mkdirSync(join(owner, 'skills', 'changelog'), { recursive: true });
  mkdirSync(join(skills, 'release-notes'), { recursive: true });
  writeFileSync(join(owner, 'config.toml'), 'model = "a"\n');
  writeFileSync(join(owner, 'hooks.json'), '{}\n');

  await ctx.runLaunch(
    { variable: 'AGENT_HOME', defaultFolder: '.agent', home, owner: null, skills },
    ['true'],
    { AGENT_HOME: owner },
  );

  expect({
    config: readlinkSync(join(home, 'config.toml')),
    hooks: readlinkSync(join(home, 'hooks.json')),
    skills: readdirSync(join(home, 'skills')).toSorted(),
    owner: readdirSync(join(owner, 'skills')),
  }).toStrictEqual({
    config: join(owner, 'config.toml'),
    hooks: join(owner, 'hooks.json'),
    skills: ['changelog', 'release-notes'],
    owner: ['changelog'],
  });
});

test('it takes the default folder under HOME as the owner when the variable is unset', async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'agent-home');

  mkdirSync(join(ctx.directory, 'user', '.agent'), { recursive: true });
  writeFileSync(join(ctx.directory, 'user', '.agent', 'config.toml'), 'model = "a"\n');

  await ctx.runLaunch(
    {
      variable: 'AGENT_HOME',
      defaultFolder: '.agent',
      home,
      owner: null,
      skills: join(ctx.directory, 'atc-skills', 'skills'),
    },
    ['true'],
    { HOME: join(ctx.directory, 'user') },
  );

  expect(readlinkSync(join(home, 'config.toml'))).toBe(
    join(ctx.directory, 'user', '.agent', 'config.toml'),
  );
});
