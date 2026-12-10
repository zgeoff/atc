import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { GROK_HOME_LAUNCH_SCRIPT } from './grok-home-launch-script';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-grok-home-launch-');

  return {
    directory: temporaryDirectory.path,
    runLaunch: async (home: string, owner: string, argv: readonly string[]) => {
      const child = Bun.spawn(['sh', '-c', GROK_HOME_LAUNCH_SCRIPT, 'sh', home, owner, ...argv], {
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

test("it makes no session store in an owner's home that has none", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'grok-home');
  const owner = join(ctx.directory, 'owner home');

  mkdirSync(owner);

  await ctx.runLaunch(home, owner, ['true']);

  expect([existsSync(join(home, 'sessions')), existsSync(join(owner, 'sessions'))]).toStrictEqual([
    false,
    false,
  ]);
});
